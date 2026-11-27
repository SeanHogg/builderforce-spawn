import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Bridge, StudioNotConnectedError } from "./bridge";

let dir: string;
let bridge: Bridge;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "spawn-bridge-"));
  bridge = await Bridge.start({ dir, pollWaitMs: 300, staleAfterMs: 25_000 });
});

afterEach(() => {
  bridge.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = (method: string, route: string, body?: unknown, headers: Record<string, string> = { "x-spawn-token": bridge.token }) =>
  fetch(`http://127.0.0.1:${bridge.port}${route}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("bridge", () => {
  it("refuses a caller without the key", async () => {
    const res = await call("GET", "/poll", undefined, {});
    expect(res.status).toBe(401);
    const wrong = await call("GET", "/poll", undefined, { "x-spawn-token": "nope" });
    expect(wrong.status).toBe(401);
  });

  it("refuses any request with an Origin header, even with the key", async () => {
    const res = await call("GET", "/poll", undefined, { "x-spawn-token": bridge.token, origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("persists its port and key in bridge.json and reuses them", async () => {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "bridge.json"), "utf8")) as { port: number; token: string };
    expect(saved).toEqual({ port: bridge.port, token: bridge.token });
    bridge.close();
    bridge = await Bridge.start({ dir });
    expect(bridge.token).toBe(saved.token);
    expect(bridge.port).toBe(saved.port);
  });

  it("leaves a live peer's files alone and reports itself as a peer", async () => {
    const file = path.join(dir, "bridge.json");
    const before = fs.readFileSync(file, "utf8");
    const second = await Bridge.start({ dir, probeTimeoutMs: 200 });
    try {
      expect(second.peer).toBe(true);
      expect(second.port).toBe(bridge.port);
      expect(second.status().peer).toBe(true);
      expect(fs.readFileSync(file, "utf8")).toBe(before);
      await expect(second.requestSnapshot(50)).rejects.toBeInstanceOf(StudioNotConnectedError);
    } finally {
      second.close();
    }
  });

  it("answers GET /health with 200 for the key, 401 without it, and a probe never counts as a plugin poll", async () => {
    expect((await call("GET", "/health")).status).toBe(200);
    expect((await call("GET", "/health", undefined, { "x-spawn-token": "nope" })).status).toBe(401);
    expect(bridge.status().connected).toBe(false);
  });

  it("treats a saved port held by a program that never answers as a dead peer (a timeout is not alive)", async () => {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "bridge.json"), "utf8")) as { port: number; token: string };
    bridge.close();
    const silent = http.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(saved.port, "127.0.0.1", resolve));
    try {
      bridge = await Bridge.start({ dir, probeTimeoutMs: 200 });
      expect(bridge.peer).toBe(false);
    } finally {
      silent.closeAllConnections();
      await new Promise((resolve) => silent.close(resolve));
    }
  });

  it("treats a foreign server that answers 404 to everything as not-a-peer (it must reject a wrong key)", async () => {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "bridge.json"), "utf8")) as { port: number; token: string };
    bridge.close();
    const foreign = http.createServer((_req, res) => { res.writeHead(404).end(); });
    await new Promise<void>((resolve) => foreign.listen(saved.port, "127.0.0.1", resolve));
    try {
      bridge = await Bridge.start({ dir, probeTimeoutMs: 200 });
      expect(bridge.peer).toBe(false);
    } finally {
      foreign.closeAllConnections();
      await new Promise((resolve) => foreign.close(resolve));
    }
  });

  it("takes a new port and rewrites bridge.json when the saved port is held by a dead peer", async () => {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "bridge.json"), "utf8")) as { port: number; token: string };
    bridge.close();
    // Something else (answers 401: not this key) now holds the saved port.
    const squatter = http.createServer((_req, res) => { res.writeHead(401).end(); });
    await new Promise<void>((resolve) => squatter.listen(saved.port, "127.0.0.1", resolve));
    try {
      bridge = await Bridge.start({ dir, probeTimeoutMs: 200 });
      expect(bridge.peer).toBe(false);
      expect(bridge.port).not.toBe(saved.port);
      const rewritten = JSON.parse(fs.readFileSync(path.join(dir, "bridge.json"), "utf8")) as { port: number; token: string };
      expect(rewritten).toEqual({ port: bridge.port, token: saved.token });
    } finally {
      squatter.closeAllConnections();
      await new Promise((resolve) => squatter.close(resolve));
    }
  });

  it("answers an idle poll with nothing after the quiet timeout", async () => {
    const reply = (await (await call("GET", "/poll")).json()) as { wantSnapshot: boolean; jobs: unknown[] };
    expect(reply).toEqual({ wantSnapshot: false, jobs: [] });
  });

  it("a snapshot request reaches the plugin and its answer comes back", async () => {
    const plugin = (async () => {
      const reply = (await (await call("GET", "/poll")).json()) as { wantSnapshot: boolean };
      expect(reply.wantSnapshot).toBe(true);
      await call("POST", "/snapshot", { tree: "Workspace [Workspace]", scripts: [], placeName: "Obby" });
    })();
    const snapshot = await bridge.requestSnapshot(5_000);
    await plugin;
    expect(snapshot.placeName).toBe("Obby");
    expect(bridge.status().connected).toBe(true);
    expect(bridge.status().placeName).toBe("Obby");
  });

  it("a build is handed over as a job and its result returned", async () => {
    const plugin = (async () => {
      const reply = (await (await call("GET", "/poll")).json()) as { jobs: Array<{ id: string; ops: Array<{ op: string }> }> };
      const job = reply.jobs[0]!;
      expect(job.ops[0]!.op).toBe("delete");
      await call("POST", "/result", { jobId: job.id, applied: 1, failed: [] });
    })();
    const result = await bridge.submitOps([{ op: "delete", path: "Workspace/Old" }], 5_000);
    await plugin;
    expect(result).toEqual({ applied: 1, failed: [] });
  });

  it("without a plugin a snapshot times out as not connected", async () => {
    await expect(bridge.requestSnapshot(150)).rejects.toBeInstanceOf(StudioNotConnectedError);
    expect(bridge.status().connected).toBe(false);
  });

  it("play-test errors are collected once each and taken by a build", async () => {
    await call("POST", "/log", { lines: ["boom", "boom", "bang"] });
    expect(bridge.status().errors).toBe(2);
    expect(bridge.takeErrors()).toEqual(["boom", "bang"]);
    expect(bridge.takeErrors()).toEqual([]);
  });

  it("caps the log at 40 lines of 600 characters", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `${i}:${"x".repeat(700)}`);
    await call("POST", "/log", { lines });
    const taken = bridge.takeErrors();
    expect(taken).toHaveLength(40);
    expect(taken.every((line) => Array.from(line).length <= 600)).toBe(true);
  });

  it("rejects a body past 4 MB", async () => {
    const res = await call("POST", "/snapshot", { tree: "x".repeat(4 * 1024 * 1024 + 10), scripts: [], placeName: "" });
    expect(res.status).toBe(413);
  });

  it("answers unknown routes with 404 and a malformed result with 400", async () => {
    expect((await call("GET", "/nope")).status).toBe(404);
    expect((await call("POST", "/result", { applied: 1 })).status).toBe(400);
  });
});

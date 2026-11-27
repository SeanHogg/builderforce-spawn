/**
 * The loopback bridge between Spawn and the Spawn Studio plugin (port of `bridge.rs`).
 *
 * Roblox Studio plugins can make HTTP requests but cannot accept them, so the plugin
 * LONG-POLLS this server: each `GET /poll` waits until Spawn has something for it ("send me a
 * picture of the place" or "apply this build") or until a quiet timeout, then polls again.
 * Everything the plugin sends back (the picture, a build's result, play-test errors) is a POST.
 *
 * Bound to 127.0.0.1 only, on a port remembered across launches (the plugin file has it baked
 * in). Every request must carry the bridge key from that same file, and requests with a browser
 * `Origin` are refused outright, so a web page cannot drive Studio even if it guessed the port.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { PROBE_TIMEOUT_MS, TOKEN_HEADER, TOO_LARGE, isObject, peerAlive, readJson } from "./bridgeHttp";

/** The first port tried; the next few are tried after it if it is taken. */
export const PREFERRED_PORT = 34873;
const PORT_ATTEMPTS = 12;
/** How long a poll waits for work before answering "nothing yet". */
const POLL_WAIT_MS = 15_000;
/** A plugin that has not polled for this long is not connected. */
const STALE_AFTER_MS = 25_000;
const MAX_ERRORS = 40;
const MAX_ERROR_CHARS = 600;

/** The plugin's picture of the open place. */
export interface Snapshot {
  tree: string;
  scripts: unknown[];
  placeName: string;
}

/** What the plugin did with a build. */
export interface JobResult {
  applied: number;
  failed: unknown[];
}

export interface BridgeStatus {
  connected: boolean;
  placeName: string | null;
  errors: number;
  pluginInstalled: boolean;
  /** Another Spawn (a second window, or the desktop app) already owns the saved port. */
  peer: boolean;
}

/** No plugin answered in time: Studio is closed, or the plugin is not loaded. */
export class StudioNotConnectedError extends Error {
  readonly code = "studio_not_connected";
  constructor() {
    super("Roblox Studio is not connected");
  }
}

export interface BridgeOptions {
  /** The data directory holding `bridge.json` (`~/.builderforce/spawn`, or `SPAWN_HOME`). */
  dir: string;
  /** Whether the plugin file is in Studio's plugins folder; reported in {@link BridgeStatus}. */
  pluginInstalled?: () => boolean;
  /** Test seams: the quiet-poll length and the staleness window. */
  pollWaitMs?: number;
  staleAfterMs?: number;
  /** How long to wait for a live peer on the saved port to answer its `/health` probe; no answer in time is a dead peer. */
  probeTimeoutMs?: number;
  /** Receives an error a request handler threw, so it is reported rather than left unhandled. */
  onError?: (error: unknown) => void;
}

interface BridgeFile {
  port: number;
  token: string;
}

interface Job {
  id: string;
  ops: unknown;
}

const newToken = (): string => crypto.randomBytes(16).toString("hex");

function readSaved(file: string): BridgeFile | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<BridgeFile>;
    return typeof parsed.port === "number" && typeof parsed.token === "string" && parsed.token
      ? { port: parsed.port, token: parsed.token }
      : undefined;
  } catch {
    return undefined;
  }
}

function listenOn(server: http.Server, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const onError = () => resolve(false);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve(true);
    });
  });
}

export class Bridge {
  private lastPoll: number | undefined;
  private wantSnapshot = false;
  private snapshot: Snapshot | undefined;
  private snapshotSeq = 0;
  private jobs: Job[] = [];
  private readonly results = new Map<string, JobResult>();
  private errors: string[] = [];
  private closed = false;
  /** Everything waiting for state to change: polls, snapshot requests, build submissions. */
  private waiters = new Set<() => void>();

  private constructor(
    private readonly server: http.Server | undefined,
    readonly port: number,
    readonly token: string,
    private readonly opts: BridgeOptions,
  ) {}

  /** True when another Spawn owns the port: this bridge serves nothing and never touches the files. */
  get peer(): boolean {
    return this.server === undefined;
  }

  /**
   * Bind (on the remembered port when it is free) and serve. The caller installs the plugin
   * with this bridge's `port` and `token`.
   */
  static async start(opts: BridgeOptions): Promise<Bridge> {
    const file = path.join(opts.dir, "bridge.json");
    const saved = readSaved(file);
    const token = saved?.token ?? newToken();
    const candidates = [saved?.port ?? PREFERRED_PORT, ...Array.from({ length: PORT_ATTEMPTS }, (_, i) => PREFERRED_PORT + i)];
    for (const port of candidates) {
      const server = http.createServer();
      if (!(await listenOn(server, port))) {
        server.close();
        // The saved port is taken: by a live Spawn (leave its files alone) or by something else.
        if (saved && port === saved.port && (await peerAlive(saved.port, saved.token, opts.probeTimeoutMs ?? PROBE_TIMEOUT_MS))) {
          return new Bridge(undefined, saved.port, saved.token, opts);
        }
        continue;
      }
      fs.mkdirSync(opts.dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ port, token } satisfies BridgeFile, null, 2));
      const bridge = new Bridge(server, port, token, opts);
      server.on("request", (req, res) => {
        bridge.handle(req, res).catch((e: unknown) => {
          opts.onError?.(e);
          if (res.headersSent) res.destroy();
          else bridge.reply(res, 500, { error: "internal error" });
        });
      });
      return bridge;
    }
    throw new Error("no free port for the Studio bridge");
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.notify();
    this.server?.close();
    this.server?.closeAllConnections();
  }

  status(): BridgeStatus {
    const staleAfter = this.opts.staleAfterMs ?? STALE_AFTER_MS;
    return {
      connected: this.lastPoll !== undefined && Date.now() - this.lastPoll < staleAfter,
      placeName: this.snapshot?.placeName || null,
      errors: this.errors.length,
      pluginInstalled: this.opts.pluginInstalled?.() ?? false,
      peer: this.peer,
    };
  }

  /** The play-test errors reported since the last build that read them. */
  takeErrors(): string[] {
    const taken = this.errors;
    this.errors = [];
    return taken;
  }

  /** Ask the plugin for a fresh picture of the place and wait for it. */
  async requestSnapshot(timeoutMs: number): Promise<Snapshot> {
    if (this.peer) throw new StudioNotConnectedError();
    const deadline = Date.now() + timeoutMs;
    const since = this.snapshotSeq;
    this.wantSnapshot = true;
    this.notify();
    while (this.snapshotSeq === since) {
      const left = deadline - Date.now();
      if (left <= 0 || this.closed) {
        this.wantSnapshot = false;
        throw new StudioNotConnectedError();
      }
      await this.changed(left);
    }
    return this.snapshot ?? { tree: "", scripts: [], placeName: "" };
  }

  /** Hand a build's operations to the plugin and wait for what it did with them. */
  async submitOps(ops: unknown, timeoutMs: number): Promise<JobResult> {
    if (this.peer) throw new StudioNotConnectedError();
    const id = newToken();
    const deadline = Date.now() + timeoutMs;
    this.jobs.push({ id, ops });
    this.notify();
    for (;;) {
      const result = this.results.get(id);
      if (result) {
        this.results.delete(id);
        return result;
      }
      const left = deadline - Date.now();
      if (left <= 0 || this.closed) {
        this.jobs = this.jobs.filter((job) => job.id !== id);
        throw new StudioNotConnectedError();
      }
      await this.changed(left);
    }
  }

  /** Resolves on the next state change or after `ms`, whichever is first. No busy loop. */
  private changed(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }

  private notify(): void {
    for (const wake of [...this.waiters]) wake();
  }

  /**
   * Answer and close the connection: the plugin makes one request at a time, and a kept-alive
   * socket to a bridge that restarts is a stale socket (the caller's next request would be reset).
   */
  private reply(res: http.ServerResponse, status: number, body: unknown): void {
    if (res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(body));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const respond = (status: number, body: unknown) => this.reply(res, status, body);
    if (req.headers.origin !== undefined) return respond(403, { error: "browser origins are not allowed" });
    if (!this.tokenMatches(req.headers[TOKEN_HEADER])) return respond(401, { error: "unknown plugin" });

    const route = `${req.method} ${(req.url ?? "").split("?")[0]}`;
    switch (route) {
      case "GET /health":
        return respond(200, { ok: true });
      case "GET /poll":
        return respond(200, await this.poll(res));
      case "POST /snapshot": {
        const body = await readJson(req);
        if (body === TOO_LARGE) return respond(413, { error: "body too large" });
        if (!isObject(body)) return respond(400, { error: "unreadable snapshot" });
        this.snapshot = {
          tree: typeof body.tree === "string" ? body.tree : "",
          scripts: Array.isArray(body.scripts) ? body.scripts : [],
          placeName: typeof body.placeName === "string" ? body.placeName : "",
        };
        this.snapshotSeq += 1;
        this.notify();
        return respond(200, { ok: true });
      }
      case "POST /result": {
        const body = await readJson(req);
        if (body === TOO_LARGE) return respond(413, { error: "body too large" });
        if (!isObject(body) || typeof body.jobId !== "string") return respond(400, { error: "missing jobId" });
        this.results.set(body.jobId, {
          applied: typeof body.applied === "number" ? body.applied : 0,
          failed: Array.isArray(body.failed) ? body.failed : [],
        });
        this.notify();
        return respond(200, { ok: true });
      }
      case "POST /log": {
        const body = await readJson(req);
        if (body === TOO_LARGE) return respond(413, { error: "body too large" });
        const lines = isObject(body) && Array.isArray(body.lines) ? body.lines : [];
        for (const line of lines) {
          if (typeof line !== "string" || this.errors.length >= MAX_ERRORS) continue;
          const capped = Array.from(line).slice(0, MAX_ERROR_CHARS).join("");
          if (!this.errors.includes(capped)) this.errors.push(capped);
        }
        return respond(200, { ok: true });
      }
      default:
        return respond(404, { error: "not found" });
    }
  }

  private tokenMatches(header: string | string[] | undefined): boolean {
    if (typeof header !== "string") return false;
    const given = Buffer.from(header);
    const expected = Buffer.from(this.token);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  /** Wait for work (a snapshot request or a build), or answer "nothing" after a while. */
  private async poll(res: http.ServerResponse): Promise<{ wantSnapshot: boolean; jobs: Job[] }> {
    let aborted = false;
    res.once("close", () => {
      aborted = true;
      this.notify();
    });
    const deadline = Date.now() + (this.opts.pollWaitMs ?? POLL_WAIT_MS);
    this.lastPoll = Date.now();
    for (;;) {
      if (!aborted && !this.closed && (this.wantSnapshot || this.jobs.length > 0)) {
        const reply = { wantSnapshot: this.wantSnapshot, jobs: this.jobs };
        this.wantSnapshot = false;
        this.jobs = [];
        this.lastPoll = Date.now();
        return reply;
      }
      const left = deadline - Date.now();
      if (left <= 0 || aborted || this.closed) {
        this.lastPoll = Date.now();
        return { wantSnapshot: false, jobs: [] };
      }
      await this.changed(left);
    }
  }
}

import { describe, expect, it, vi } from "vitest";
import { StudioNotConnectedError } from "./bridge";
import { runBuild, type BuildDeps } from "./build";
import { SpawnError } from "./spawnClient";

function deps(over: Partial<BuildDeps> = {}) {
  const build = vi.fn(async () => ({ reply: "Done", ops: [{ op: "delete", path: "Workspace/Old" }], tokensUsed: 120, balance: 880 }));
  const submitOps = vi.fn(async () => ({ applied: 1, failed: [] }));
  const full: BuildDeps = {
    bridge: {
      requestSnapshot: async () => ({ tree: "Workspace", scripts: [], placeName: "Obby" }),
      takeErrors: () => ["boom"],
      submitOps,
    },
    client: { build },
    requireSignedIn: async () => undefined,
    ...over,
  };
  return { full, build, submitOps };
}

describe("runBuild", () => {
  it("fails with studio_not_connected before any API call", async () => {
    const { full, build } = deps({
      bridge: {
        requestSnapshot: async () => { throw new StudioNotConnectedError(); },
        takeErrors: () => [],
        submitOps: async () => ({ applied: 0, failed: [] }),
      },
    });
    await expect(runBuild(full, "make an obby", [])).rejects.toMatchObject({ code: "studio_not_connected" });
    expect(build).not.toHaveBeenCalled();
  });

  it("applies the returned ops and returns the window's result shape", async () => {
    const { full, build, submitOps } = deps();
    const out = await runBuild(full, "make an obby", [{ role: "player", text: "hi" }]);
    expect(build).toHaveBeenCalledWith(
      { prompt: "make an obby", history: [{ role: "player", text: "hi" }], place: { tree: "Workspace", scripts: [], errors: ["boom"] } },
      240_000,
    );
    expect(submitOps).toHaveBeenCalledWith([{ op: "delete", path: "Workspace/Old" }], 90_000);
    expect(out).toEqual({
      reply: "Done", refused: false, next: [], tokensUsed: 120, balance: 880, rejected: [],
      applied: 1, failed: [], placeName: "Obby", fixedErrors: 1,
    });
  });

  it("does not touch Studio when the build has no ops", async () => {
    const { full, submitOps } = deps({ client: { build: async () => ({ reply: "No", refused: true, ops: [] }) } });
    const out = await runBuild(full, "x", []);
    expect(submitOps).not.toHaveBeenCalled();
    expect(out.refused).toBe(true);
    expect(out.applied).toBe(0);
  });

  it("reports studio_lost when the plugin vanishes before applying", async () => {
    const { full } = deps();
    full.bridge.submitOps = async () => { throw new StudioNotConnectedError(); };
    await expect(runBuild(full, "x", [])).rejects.toMatchObject({ code: "studio_lost" });
  });

  it("refuses an empty prompt and a signed-out player", async () => {
    await expect(runBuild(deps().full, "  ", [])).rejects.toMatchObject({ code: "prompt_empty" });
    const { full } = deps({ requireSignedIn: async () => { throw new SpawnError("signed_out", "no"); } });
    await expect(runBuild(full, "x", [])).rejects.toMatchObject({ code: "signed_out" });
  });
});

/**
 * One build, end to end (port of `spawn/src-tauri/src/build.rs`): a fresh picture of the open
 * place (and the errors the last play-test printed) goes to `/api/spawn/build`; the operations
 * that come back go to the Studio plugin, which applies them as one undo step.
 *
 * The picture is taken BEFORE the platform is asked, so a build never runs (or costs anything)
 * while Studio is closed, the one failure a player hits most.
 */
import { StudioNotConnectedError, type Bridge, type JobResult } from "./bridge";
import { BUILD_TIMEOUT_MS, SpawnError, type BuildRequest, type BuildResponse } from "./spawnClient";

/** How long the plugin has to send a picture of the place. */
export const SNAPSHOT_WAIT_MS = 8_000;
/** How long the plugin has to apply a build it was just handed. */
export const APPLY_WAIT_MS = 90_000;

/** What the window shows after a build; the same shape the Tauri `build` command returned. */
export interface BuildOutcome {
  reply: string | null;
  refused: boolean;
  next: unknown[];
  tokensUsed: number;
  balance: number | null;
  rejected: unknown[];
  applied: number;
  failed: unknown[];
  placeName: string;
  fixedErrors: number;
}

export interface BuildDeps {
  bridge: Pick<Bridge, "requestSnapshot" | "takeErrors" | "submitOps">;
  client: { build(request: BuildRequest, timeoutMs: number): Promise<BuildResponse> };
  /** Fails with `signed_out` before anything else happens when nobody is signed in. */
  requireSignedIn(): Promise<void>;
}

export async function runBuild(deps: BuildDeps, prompt: string, history: unknown[]): Promise<BuildOutcome> {
  if (!prompt.trim()) throw new SpawnError("prompt_empty", "Tell Spawn what to build");
  await deps.requireSignedIn();

  let place;
  try {
    place = await deps.bridge.requestSnapshot(SNAPSHOT_WAIT_MS);
  } catch (e) {
    if (e instanceof StudioNotConnectedError) throw new SpawnError("studio_not_connected", e.message);
    throw e;
  }
  const errors = deps.bridge.takeErrors();

  const out = await deps.client.build(
    { prompt, history, place: { tree: place.tree, scripts: place.scripts, errors } },
    BUILD_TIMEOUT_MS,
  );

  const ops = Array.isArray(out.ops) ? out.ops : [];
  let result: JobResult = { applied: 0, failed: [] };
  if (ops.length > 0) {
    // The build was paid for; a plugin that vanished between the picture and now still gets
    // the operations if it comes back within the wait.
    try {
      result = await deps.bridge.submitOps(ops, APPLY_WAIT_MS);
    } catch (e) {
      if (e instanceof StudioNotConnectedError) {
        throw new SpawnError("studio_lost", "Roblox Studio disconnected before the build was applied");
      }
      throw e;
    }
  }

  return {
    reply: out.reply ?? null,
    refused: out.refused ?? false,
    next: out.next ?? [],
    tokensUsed: out.tokensUsed ?? 0,
    balance: out.balance ?? null,
    rejected: out.rejected ?? [],
    applied: result.applied,
    failed: result.failed,
    placeName: place.placeName,
    fixedErrors: errors.length,
  };
}

/**
 * The handlers behind the window's `invoke(cmd, args)` calls: the same command names and result
 * shapes the Tauri app's commands had (`account.rs`, `studio.rs`, `build.rs`), so the UI runs
 * unchanged. The token comes from VS Code's authentication API (provider `builderforce`, scope
 * `spawn`); Spawn's sign-out clears only Spawn's own state.
 * Deliberately free of `vscode` imports: everything host-specific arrives through {@link CommandDeps}.
 */
import type { Bridge, BridgeStatus } from "./bridge";
import { runBuild } from "./build";
import type { BuilderforceApi } from "./builderforceApi";
import { SpawnError, type SpawnAccountView, type SpawnClient, type SpawnTokenSource } from "./spawnClient";

export type CommandHandler = (args: Record<string, unknown>) => Promise<unknown>;

export interface CommandDeps {
  api: Pick<BuilderforceApi, "getWebUrl">;
  /** Spawn's token, from the `builderforce` authentication provider (scope `spawn`). */
  token: SpawnTokenSource;
  client: Pick<SpawnClient, "account" | "build" | "reachable">;
  bridge: Pick<Bridge, "requestSnapshot" | "takeErrors" | "submitOps" | "status">;
  /** Writes the Studio plugin for the bridge's port and key; returns the file written. */
  installPlugin(): string;
  openExternal(url: string): Promise<void>;
  /** Spawn's own signed-out flag (kept across restarts); the Builderforce account is never touched. */
  localSignOut: { isSignedOut(): boolean; set(value: boolean): Promise<void> };
  /** Tells the user their Builderforce account stays signed in (localized). */
  notifySignedOut(): void;
  /** Shown when another Spawn window or app already owns the Studio bridge (localized). */
  peerNotice: string;
  /** Receives an error a handler absorbed into a state (e.g. a failed token mint), so it is logged, not lost. */
  reportError?(error: unknown): void;
}

/** The sign-in as the window shows it. */
interface SignInProgress {
  state: "Idle" | "Waiting" | "Failed";
  /** Always absent: the approval happens in the editor's own prompt, so the window shows waiting text, not a code. */
  userCode?: undefined;
  reason?: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export function createCommands(deps: CommandDeps): Record<string, CommandHandler> {
  let signIn: SignInProgress = { state: "Idle" };
  /** Bumped by a cancel, so a sign-in that finishes afterwards does not change the state. */
  let attempt = 0;

  /** Set once a session was seen, so losing it reads as "you were signed out", not a first visit. */
  let hadSession = false;

  /**
   * Is there a session? `unavailable` is a `getSession` that THREW (the platform could not mint a
   * token: network, 5xx, 429), which is not the same as `none` (signed out / refused). Only `none`
   * is a source of `signed_out`.
   */
  const probeSession = async (): Promise<"session" | "none" | "unavailable"> => {
    if (deps.localSignOut.isSignedOut()) return "none";
    try {
      return (await deps.token({ silent: true })) ? "session" : "none";
    } catch (e) {
      deps.reportError?.(e);
      return "unavailable";
    }
  };

  const hasSession = async (): Promise<boolean> => (await probeSession()) === "session";

  const requireSignedIn = async (): Promise<void> => {
    const state = await probeSession();
    if (state === "unavailable") throw new SpawnError("internal", "Builderforce is unavailable");
    if (state === "none") throw new SpawnError("signed_out", "not signed in to Spawn");
  };

  return {
    async account_state() {
      const web = deps.api.getWebUrl();
      const probed = await probeSession();
      const reachable = probed !== "unavailable" && (await deps.client.reachable());
      if (!reachable) {
        // A mint that failed because the platform is unavailable is not a lost session: report the
        // session as it was last seen, never `expired`.
        const signedIn = !deps.localSignOut.isSignedOut() && (hadSession || probed === "session");
        return { signedIn, signIn, expired: false, reachable: false, error: null, web };
      }
      const signedIn = probed === "session";
      if (signedIn) hadSession = true;
      return { signedIn, signIn, expired: !signedIn && hadSession, reachable: true, error: null, web };
    },

    async account_sign_in() {
      if (signIn.state === "Waiting") return;
      const mine = ++attempt;
      signIn = { state: "Waiting" };
      void (async () => {
        try {
          const token = await deps.token({ createIfNone: true });
          if (mine !== attempt) return;
          if (!token) throw new Error("no session");
          await deps.localSignOut.set(false);
          signIn = { state: "Idle" };
        } catch {
          if (mine === attempt) signIn = { state: "Failed", reason: "denied" };
        }
      })();
    },

    async account_sign_in_cancel() {
      attempt++;
      signIn = { state: "Idle" };
    },

    /** Clears Spawn's own state only; the Builderforce account stays signed in. */
    async account_sign_out() {
      attempt++;
      signIn = { state: "Idle" };
      hadSession = false;
      await deps.localSignOut.set(true);
      deps.notifySignedOut();
    },

    async spawn_account(): Promise<SpawnAccountView> {
      await requireSignedIn();
      return deps.client.account();
    },

    async account_open_web(args) {
      const path = text(args.path);
      if (!path.startsWith("/") || path.startsWith("//")) throw new SpawnError("internal", "invalid path");
      await deps.openExternal(`${deps.api.getWebUrl()}${path}`);
    },

    async studio_status(): Promise<BridgeStatus & { note: string | null }> {
      const status = deps.bridge.status();
      return { ...status, note: status.peer ? deps.peerNotice : null };
    },

    async studio_reinstall_plugin() {
      try {
        return deps.installPlugin();
      } catch (e) {
        throw new SpawnError("plugin_install_failed", e instanceof Error ? e.message : String(e));
      }
    },

    async build(args) {
      const history = Array.isArray(args.history) ? args.history : [];
      return runBuild({ bridge: deps.bridge, client: deps.client, requireSignedIn }, text(args.prompt), history);
    },
  };
}

/** A thrown value as the window receives it: `{ code, message }`. */
export function toUiError(e: unknown): { code: string; message: string } {
  if (e instanceof SpawnError) return { code: e.code, message: e.message };
  return { code: "internal", message: e instanceof Error ? e.message : String(e) };
}

import { describe, expect, it, vi } from "vitest";
import { createCommands, type CommandDeps } from "./commands";

function deps(token: CommandDeps["token"], reachable = true, reportError = vi.fn()): CommandDeps {
  return {
    api: { getWebUrl: () => "https://web.example" },
    token,
    client: { reachable: async () => reachable, account: vi.fn(), build: vi.fn() } as never,
    bridge: {} as never,
    installPlugin: () => "",
    openExternal: async () => undefined,
    localSignOut: { isSignedOut: () => false, set: async () => undefined },
    notifySignedOut: () => undefined,
    peerNotice: "peer",
    reportError,
  };
}

describe("account_state", () => {
  it("maps a thrown getSession (platform unavailable) to reachable:false, never expired, and reports it", async () => {
    const report = vi.fn();
    const handlers = createCommands(deps(async () => { throw new Error("mint unavailable"); }, true, report));
    const state = (await handlers.account_state!({})) as { reachable: boolean; expired: boolean; signedIn: boolean };
    expect(state.reachable).toBe(false);
    expect(state.expired).toBe(false);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("keeps the last-seen session when the mint becomes unavailable after being signed in", async () => {
    let fail = false;
    const handlers = createCommands(deps(async () => { if (fail) throw new Error("down"); return "tok"; }));
    expect(((await handlers.account_state!({})) as { signedIn: boolean }).signedIn).toBe(true);
    fail = true;
    const state = (await handlers.account_state!({})) as { signedIn: boolean; reachable: boolean; expired: boolean };
    expect(state).toMatchObject({ signedIn: true, reachable: false, expired: false });
  });

  it("still reports expired when the session is genuinely gone (undefined, not a throw)", async () => {
    let has = true;
    const handlers = createCommands(deps(async () => (has ? "tok" : undefined)));
    await handlers.account_state!({});
    has = false;
    expect(await handlers.account_state!({})).toMatchObject({ signedIn: false, expired: true, reachable: true });
  });
});

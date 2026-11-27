/**
 * Typed client for Spawn's two platform routes (`/api/spawn/account`, `/api/spawn/build`; see
 * `api/src/presentation/routes/spawnRoutes.ts`). The token comes from a {@link SpawnTokenSource}
 * (VS Code's authentication API, scope `spawn`) on every call; nothing here holds one.
 */
import type { BuilderforceApi } from "./builderforceApi";

/** The session's access token, or `undefined` when there is no session. `silent` never prompts. */
export type SpawnTokenSource = (options: { silent?: boolean; createIfNone?: boolean }) => Promise<string | undefined>;

/** A refusal Spawn's window shows in the player's language: a stable `code` plus English detail. */
export class SpawnError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** What `GET /api/spawn/account` returns (the fields the window reads; the rest passes through). */
export interface SpawnAccountView {
  age: string;
  minAge: number;
  membership: string;
  monthlyCents: number;
  balance: number;
  canBuild: boolean;
  membershipOpen: boolean;
  trial: { available?: boolean } & Record<string, unknown>;
  trialDays: number;
  trialTokens: number;
  packs: Array<{ id: string; cents: number; tokens: number; estimatedBuilds: number }>;
  activity: unknown[];
}

export interface BuildPlace {
  tree: string;
  scripts: unknown[];
  errors: string[];
}

export interface BuildRequest {
  prompt: string;
  history: unknown[];
  place: BuildPlace;
}

/** What `POST /api/spawn/build` returns. */
export interface BuildResponse {
  buildId?: string;
  reply?: string | null;
  refused?: boolean;
  ops?: unknown[];
  rejected?: unknown[];
  next?: unknown[];
  tokensUsed?: number;
  balance?: number | null;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

/** A call is one round trip; the platform's own build timeout is the long one. */
const ACCOUNT_TIMEOUT_MS = 30_000;
export const BUILD_TIMEOUT_MS = 240_000;
const REACHABLE_TIMEOUT_MS = 3_000;

export class SpawnClient {
  constructor(
    private readonly api: Pick<BuilderforceApi, "getBaseUrl" | "invalidateScopedToken">,
    private readonly token: SpawnTokenSource,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}

  /** Can the platform be reached right now? Any HTTP answer from the public price list counts. */
  async reachable(): Promise<boolean> {
    try {
      await this.fetchImpl(`${this.api.getBaseUrl()}/api/spawn/prices`, { method: "GET", headers: {}, signal: AbortSignal.timeout(REACHABLE_TIMEOUT_MS) });
      return true;
    } catch {
      // No answer at all is the answer: the platform is unreachable (the caller shows the offline state).
      return false;
    }
  }

  account(): Promise<SpawnAccountView> {
    return this.call<SpawnAccountView>("GET", "/api/spawn/account", undefined, ACCOUNT_TIMEOUT_MS);
  }

  build(request: BuildRequest, timeoutMs: number = BUILD_TIMEOUT_MS): Promise<BuildResponse> {
    return this.call<BuildResponse>("POST", "/api/spawn/build", request, timeoutMs);
  }

  /**
   * One round trip. A 401 drops the Builderforce extension's cached scoped token (the silent
   * `getSession` would otherwise return the same rejected one), then retries once with a freshly
   * minted token; a second 401 is `session_rejected`.
   */
  private async call<T>(method: string, route: string, body: unknown, timeoutMs: number): Promise<T> {
    let res = await this.send(method, route, body, timeoutMs, await this.requireToken());
    if (res.status === 401) {
      this.api.invalidateScopedToken();
      res = await this.send(method, route, body, timeoutMs, await this.requireToken());
    }
    const text = await res.text();
    const parsed = parseJson(text);
    if (res.ok) return (parsed ?? {}) as T;
    if (res.status === 401) throw new SpawnError("session_rejected", "Builderforce rejected the current session; try again, or sign in again from the Builderforce extension");
    const field = (name: string) => (typeof parsed?.[name] === "string" ? (parsed[name] as string) : undefined);
    throw new SpawnError(field("code") ?? "server", `Builderforce answered ${res.status}: ${field("error") ?? text.slice(0, 200)}`);
  }

  /** `signed_out` only when there truly is no session. */
  private async requireToken(): Promise<string> {
    const token = await this.token({ silent: true });
    if (!token) throw new SpawnError("signed_out", "not signed in to Builderforce");
    return token;
  }

  private async send(method: string, route: string, body: unknown, timeoutMs: number, token: string) {
    try {
      return await this.fetchImpl(`${this.api.getBaseUrl()}${route}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new SpawnError("offline", `Builderforce could not be reached: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

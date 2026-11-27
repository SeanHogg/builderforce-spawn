import * as vscode from "vscode";
import type { SpawnTokenSource } from "./spawnClient";

/**
 * The Builderforce extension's public API (vendored, types only, from
 * `Builderforce.ai/clients/vscode/src/api/builderforceApiTypes.ts`). Keep it identical there.
 * Version 2 carries no token and no sign-in: Spawn authenticates through VS Code's
 * authentication API (see {@link getSpawnToken}).
 */
export interface BuilderforceApi {
  readonly version: 2;
  /** Gateway base URL and web app URL, from the existing configuration accessors. */
  getBaseUrl(): string;
  getWebUrl(): string;
  /** Fires `true` after a sign-in and `false` after a sign-out. */
  readonly onDidChangeSignIn: vscode.Event<boolean>;
  /**
   * Drops the cached audience-scoped token so the next silent `getSession` mints a fresh one.
   * Returns nothing and exposes no credential.
   */
  invalidateScopedToken(): void;
}

export const BUILDERFORCE_EXTENSION_ID = "builderforce.builderforce-ai";
/** The authentication provider the Builderforce extension registers, and Spawn's token scope. */
export const AUTH_PROVIDER_ID = "builderforce";
export const SPAWN_SCOPES = ["spawn"];

/** The Builderforce extension's API, activating it first. Throws a clear error when it is missing or too old. */
export async function getBuilderforceApi(): Promise<BuilderforceApi> {
  const extension = vscode.extensions.getExtension<BuilderforceApi>(BUILDERFORCE_EXTENSION_ID);
  if (!extension) throw new Error(vscode.l10n.t("The Builderforce extension is not installed."));
  const exports = extension.isActive ? extension.exports : await extension.activate();
  if (exports?.version !== 2 || typeof exports.invalidateScopedToken !== "function") {
    throw new Error(vscode.l10n.t("The installed Builderforce extension is too old for Spawn. Update the Builderforce extension."));
  }
  return exports;
}

/**
 * Spawn's token: a short-lived `aud:"spawn"` JWT from the Builderforce authentication provider
 * (valid for at least two more minutes each time). `undefined` when there is no session.
 */
export const getSpawnToken: SpawnTokenSource = async (options) => {
  const session = await vscode.authentication.getSession(AUTH_PROVIDER_ID, SPAWN_SCOPES, options);
  return session?.accessToken;
};

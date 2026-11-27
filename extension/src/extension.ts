/** Spawn: wires the Studio bridge, the plugin, the window and the commands. */
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { Bridge } from "./bridge";
import { getBuilderforceApi, getSpawnToken } from "./builderforceApi";
import { createCommands } from "./commands";
import * as plugin from "./plugin";
import { SpawnClient } from "./spawnClient";
import { SpawnViewProvider, VIEW_ID } from "./view";

/** `~/.builderforce/spawn`, or `SPAWN_HOME`: the same folder the Tauri app uses. */
function dataDir(): string {
  return process.env.SPAWN_HOME || path.join(os.homedir(), ".builderforce", "spawn");
}

let bridge: Bridge | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const api = await getBuilderforceApi();
  const pluginSource = plugin.readPluginSource(context.extensionPath);
  const log = vscode.window.createOutputChannel("Spawn", { log: true });
  context.subscriptions.push(log);
  bridge = await Bridge.start({
    dir: dataDir(),
    pluginInstalled: () => plugin.installed(),
    onError: (e) => log.error("Studio bridge request failed", e instanceof Error ? e : new Error(String(e))),
  });
  const running = bridge;
  context.subscriptions.push({ dispose: () => running.close() });

  const installPlugin = () => plugin.install(pluginSource, running.port, running.token);
  // Without the plugin the bridge has nobody to talk to; the window says so and offers to
  // try again, so a failure here is not fatal. When another Spawn owns the bridge, its
  // bridge.json and plugin file are left exactly as they are.
  if (!running.peer) {
    try {
      installPlugin();
    } catch (e) {
      // The window's plugin pill also shows it; "Reinstall the Studio plugin" retries.
      log.error("Studio plugin install failed", e instanceof Error ? e : new Error(String(e)));
    }
  }

  const signedOutKey = "spawn.signedOut";
  const handlers = createCommands({
    api,
    token: getSpawnToken,
    client: new SpawnClient(api, getSpawnToken),
    bridge: running,
    installPlugin,
    openExternal: async (url) => { await vscode.env.openExternal(vscode.Uri.parse(url)); },
    localSignOut: {
      isSignedOut: () => context.globalState.get<boolean>(signedOutKey, false),
      set: async (value) => { await context.globalState.update(signedOutKey, value); },
    },
    notifySignedOut: () => {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("You are signed out of Spawn. Your Builderforce account stays signed in and is managed from the Builderforce extension."),
      );
    },
    peerNotice: vscode.l10n.t("Spawn is running in another window or app"),
    reportError: (e) => log.error("Builderforce session unavailable", e instanceof Error ? e : new Error(String(e))),
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, new SpawnViewProvider(context.extensionUri, handlers), {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("spawn.open", () => vscode.commands.executeCommand(`${VIEW_ID}.focus`)),
    vscode.commands.registerCommand("spawn.reinstallPlugin", async () => {
      try {
        const file = await handlers.studio_reinstall_plugin!({});
        void vscode.window.showInformationMessage(vscode.l10n.t("The Studio plugin is installed at {0}. Restart Roblox Studio if it was open.", String(file)));
      } catch (e) {
        void vscode.window.showErrorMessage(vscode.l10n.t("Spawn could not install its Studio plugin: {0}", e instanceof Error ? e.message : String(e)));
      }
    }),
    vscode.commands.registerCommand("spawn.signOut", () => handlers.account_sign_out!({})),
  );
}

export function deactivate(): void {
  bridge?.close();
  bridge = undefined;
}

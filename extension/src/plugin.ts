/**
 * Installing the Spawn Studio plugin (port of `plugin.rs`).
 *
 * Roblox Studio loads any `.lua` file in its local plugins folder as a plugin, so installing is
 * writing one file there. The file carries Spawn's loopback port and bridge key, so it is
 * rewritten whenever its content changes: the plugin and Spawn can never disagree about where to
 * meet. The Lua source is a build-time copy of `crates/bf-roblox/plugin/SpawnPlugin.lua`
 * (`scripts/copy-assets.mjs`), the one source shared with the Tauri app.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** The file's name in the plugins folder. */
export const PLUGIN_FILE = "SpawnPlugin.lua";

/** The plugin source's location relative to the extension root (copied in at build time). */
export const PLUGIN_SOURCE_RELATIVE = path.join("media", "SpawnPlugin.lua");

export interface PluginEnv {
  platform: NodeJS.Platform;
  homedir: string;
  /** `%LOCALAPPDATA%`; falls back to `<home>\AppData\Local` when unset. */
  localAppData?: string;
}

export const currentEnv = (): PluginEnv => ({
  platform: process.platform,
  homedir: os.homedir(),
  localAppData: process.env.LOCALAPPDATA,
});

/**
 * Studio's local plugins folder: `%LOCALAPPDATA%\Roblox\Plugins` on Windows,
 * `~/Documents/Roblox/Plugins` on macOS. `undefined` where Studio does not run.
 */
export function pluginsDir(env: PluginEnv = currentEnv()): string | undefined {
  if (env.platform === "win32") {
    const base = env.localAppData || path.win32.join(env.homedir, "AppData", "Local");
    return path.win32.join(base, "Roblox", "Plugins");
  }
  if (env.platform === "darwin") return path.posix.join(env.homedir, "Documents", "Roblox", "Plugins");
  return undefined;
}

/** The plugin's source for this port and key. */
export function render(source: string, port: number, token: string): string {
  return source.split("{{PORT}}").join(String(port)).split("{{TOKEN}}").join(token);
}

/** Write (or rewrite) the plugin into `dir`, only when its content changed. Returns the file. */
export function installInto(dir: string, source: string, port: number, token: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, PLUGIN_FILE);
  const content = render(source, port, token);
  // An unchanged file is left alone: Studio reloads a plugin whose file changes.
  let current: string | undefined;
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {
    current = undefined;
  }
  if (current !== content) fs.writeFileSync(file, content);
  return file;
}

/** Install into Studio's plugins folder; throws a clear error where Studio does not run. */
export function install(source: string, port: number, token: string, env: PluginEnv = currentEnv()): string {
  const dir = pluginsDir(env);
  if (!dir) throw new Error("Roblox Studio does not run on this system");
  return installInto(dir, source, port, token);
}

/** Is the plugin in Studio's plugins folder? */
export function installed(env: PluginEnv = currentEnv()): boolean {
  const dir = pluginsDir(env);
  return dir ? fs.existsSync(path.join(dir, PLUGIN_FILE)) : false;
}

/** Reads the build-time copy of the plugin source from the extension's folder. */
export function readPluginSource(extensionPath: string): string {
  return fs.readFileSync(path.join(extensionPath, PLUGIN_SOURCE_RELATIVE), "utf8");
}

// Build-time copy of the two files this extension shares with the Tauri app, so neither is
// duplicated in git: the window (`../spawn/ui` -> `media/ui`) and the Studio plugin source
// (`../crates/bf-roblox/plugin/SpawnPlugin.lua` -> `media/SpawnPlugin.lua`).
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(root, "..");
const media = path.join(root, "media");

fs.rmSync(media, { recursive: true, force: true });
fs.mkdirSync(media, { recursive: true });
fs.cpSync(path.join(repo, "spawn", "ui"), path.join(media, "ui"), { recursive: true });
fs.copyFileSync(
  path.join(repo, "crates", "bf-roblox", "plugin", "SpawnPlugin.lua"),
  path.join(media, "SpawnPlugin.lua"),
);
console.log("spawn: copied the window and the Studio plugin into media/");
fs.copyFileSync(path.join(repo, "LICENSE"), path.join(root, "LICENSE"));

/** The licence travels with everything this repo ships: the .vsix and the desktop installers. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file: string) => readFileSync(join(repo, file), "utf8").replaceAll("\r\n", "\n");

describe("licence", () => {
  it("the root LICENSE is the standard MIT text with our notice, word for word", () => {
    // sha256 of the text with LF line endings: changing the licence means changing this too.
    expect(createHash("sha256").update(read("LICENSE")).digest("hex")).toBe("15a9fcb4b73240d97f28c505842dff8112669d38355e15bf8a2cb0ba98e56fc8");
  });

  it("the extension and the crates declare MIT, and the build copies the root LICENSE into the .vsix", () => {
    expect(JSON.parse(read("extension/package.json")).license).toBe("MIT");
    expect(read("Cargo.toml")).toMatch(/^license = "MIT"$/m);
    expect(read("extension/scripts/copy-assets.mjs")).toContain('path.join(repo, "LICENSE"), path.join(root, "LICENSE")');
  });

  it("regression: the desktop installers bundle LICENSE and THIRD_PARTY_NOTICES", () => {
    // regression: tauri.conf.json named no licence, so the installers carried none; then only ours, and none for the Rust crates.
    const { resources } = JSON.parse(read("spawn/src-tauri/tauri.conf.json")).bundle;
    expect(resources).toEqual({ "../../LICENSE": "LICENSE", "../../THIRD_PARTY_NOTICES": "THIRD_PARTY_NOTICES" });
    for (const source of Object.keys(resources)) {
      const file = join(repo, "spawn/src-tauri", source);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf8").trim()).not.toBe("");
    }
  });
});

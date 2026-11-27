import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { install, installInto, pluginsDir, render, PLUGIN_FILE } from "./plugin";

const SOURCE = 'local PORT = {{PORT}}\nlocal TOKEN = "{{TOKEN}}"\n';

describe("plugin", () => {
  it("renders the port and key into the plugin", () => {
    const out = render(SOURCE, 34873, "abc123");
    expect(out).toContain("local PORT = 34873");
    expect(out).toContain('local TOKEN = "abc123"');
    expect(out).not.toContain("{{");
  });

  it("installs and rewrites only when the content changed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spawn-plugin-"));
    try {
      const file = installInto(dir, SOURCE, 1, "a");
      expect(path.basename(file)).toBe(PLUGIN_FILE);
      const old = new Date(2020, 0, 1);
      fs.utimesSync(file, old, old);
      installInto(dir, SOURCE, 1, "a");
      expect(fs.statSync(file).mtimeMs).toBe(old.getTime());
      installInto(dir, SOURCE, 2, "a");
      expect(fs.readFileSync(file, "utf8")).toContain("local PORT = 2");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("picks Studio's plugins folder per platform", () => {
    expect(pluginsDir({ platform: "win32", homedir: "C:\\Users\\kid", localAppData: "C:\\Users\\kid\\AppData\\Local" }))
      .toBe("C:\\Users\\kid\\AppData\\Local\\Roblox\\Plugins");
    expect(pluginsDir({ platform: "win32", homedir: "C:\\Users\\kid" })).toBe("C:\\Users\\kid\\AppData\\Local\\Roblox\\Plugins");
    expect(pluginsDir({ platform: "darwin", homedir: "/Users/kid" })).toBe("/Users/kid/Documents/Roblox/Plugins");
    expect(pluginsDir({ platform: "linux", homedir: "/home/kid" })).toBeUndefined();
  });

  it("reports a clear error where Studio does not run", () => {
    expect(() => install(SOURCE, 1, "a", { platform: "linux", homedir: "/home/kid" })).toThrow("Roblox Studio does not run on this system");
  });
});

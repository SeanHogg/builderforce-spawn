// What THIRD_PARTY_NOTICES holds and what CI checks. No cargo needed here: `crate-notices.mjs --check`, which the
// release workflow runs, holds the file to Cargo.lock.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { EMBEDDED, embeddedProblems, EXCEPTIONS, NOTICES, sharedRoot, TARGETS, thirdParty } from "./crate-notices.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("regression: the notices carry the crates' licences, with the source of each MPL-2.0 crate", () => {
  // regression: the installers carried no notice for any crate compiled into them.
  const notices = read(NOTICES);
  assert.match(notices, /^ {2}tauri \S+ {2}\S/m);
  assert.match(notices, /^Mozilla Public License Version 2\.0$/m);
  // Not assert.doesNotMatch: a failure would print the whole file.
  assert.equal(/<copyright holders>|<owner>|<year>/.exec(notices), null);
  for (const { crate, versions } of EXCEPTIONS) {
    for (const version of versions) assert.ok(notices.includes(`https://static.crates.io/crates/${crate}/${crate}-${version}.crate`), crate);
  }
});

test("regression: the WebView2 loader inside webview2-com-sys has its own licence in the notices", () => {
  // regression: cargo-about sees only the crate's licence, not Microsoft's on the library it links.
  const notices = read(NOTICES);
  for (const { texts } of EMBEDDED) for (const file of texts) assert.ok(notices.includes(read(file).trim()), file);
  const at = (version) => [{ name: "webview2-com-sys", version }];
  assert.deepEqual(embeddedProblems(at("0.39.1")), []);
  assert.match(embeddedProblems(at("0.40.0")).join(), /is 0\.40\.0, not 0\.39\.1/);
});

test("the excepted crates are the published, unmodified ones Cargo.lock names", () => {
  assert.doesNotMatch(read("Cargo.toml"), /^\[(patch|replace)\b/m);
  const locked = read("Cargo.lock").split("[[package]]");
  for (const { crate, versions } of EXCEPTIONS) {
    const entries = locked.filter((entry) => entry.includes(`name = "${crate}"`));
    assert.deepEqual(entries.map((entry) => /version = "(.*)"/.exec(entry)[1]), versions, crate);
    for (const entry of entries) assert.match(entry, /source = "registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index"/, crate);
  }
});

test("regression: the release checks the notices and the licence test before it tags, for the targets it builds", () => {
  // regression: license.test.ts ran in the extension job, after the installers were released.
  const workflow = read(".github/workflows/release.yml");
  const job = workflow.slice(workflow.indexOf("\n  test:"), workflow.indexOf("\n  tag:"));
  assert.match(job, /builderforce-inference\/\.github\/actions\/crate-notices@[0-9a-f]{40}/);
  assert.match(job, /vitest run src\/license\.test\.ts/);
  assert.deepEqual([...workflow.matchAll(/^\s+target:\s*(\S+)\s*$/gm)].map((match) => match[1]).sort(), [...TARGETS].sort());
});

test("thirdParty drops this repo's own crates only", () => {
  const records = [
    { name: "ours", source: null, manifest_path: "C:\\r\\crates\\ours\\Cargo.toml" },
    { name: "elsewhere", source: null, manifest_path: "C:\\other\\Cargo.toml" },
    { name: "published", source: "registry", manifest_path: "C:\\r\\x\\Cargo.toml" },
  ];
  assert.deepEqual(thirdParty(records, "c:/r").map((record) => record.name), ["elsewhere", "published"]);
});

test("sharedRoot: BFI_REPO, else the repo the shared action was downloaded with", () => {
  assert.equal(sharedRoot({ BFI_REPO: "/x", GITHUB_ACTION_PATH: "/a/.github/actions/crate-notices" }), resolve("/x"));
  assert.equal(sharedRoot({ GITHUB_ACTION_PATH: "/a/.github/actions/crate-notices" }), resolve("/a"));
});

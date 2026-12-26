// What THIRD_PARTY_NOTICES holds and what CI checks. No cargo needed here: `crate-notices.mjs --check`, which the
// release workflow runs, holds the file to Cargo.lock.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { BUILD_ONLY, buildOnlyProblems, EMBEDDED, embeddedProblems, EXCEPTIONS, NOTICES, sharedRoot, TARGETS, textTables, thirdParty, UNREPORTED, unreportedRecords, UPSTREAM } from "./crate-notices.mjs";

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
  const licences = read(".github/workflows/licences.yml");
  assert.match(workflow, /\n {2}licences:\n {4}uses: \.\/\.github\/workflows\/licences\.yml\n/);
  assert.match(workflow, /\n {2}tag:\n[^]*?needs: \[test, licences\]/);
  assert.match(licences, /\n {2}workflow_call:\n {2}push:/);
  assert.match(licences, /node --test scripts\/crate-notices\.test\.mjs/);
  assert.match(licences, /vitest run src\/license\.test\.ts/);
  // One commit of builderforce-inference gives the rules, for the check and for the installers.
  const pins = [...`${workflow}${licences}`.matchAll(/(?:crate-notices@|repository: SeanHogg\/builderforce-inference\n\s+ref: )(\S+)/g)].map((match) => match[1]);
  assert.equal(pins.length, 3);
  assert.equal(new Set(pins).size, 1);
  assert.match(pins[0], /^[0-9a-f]{40}$/);
  assert.deepEqual([...workflow.matchAll(/^\s+target:\s*(\S+)\s*$/gm)].map((match) => match[1]).sort(), [...TARGETS].sort());
});

test("regression: each installer gets the notices of the Rust library, before it is built", () => {
  // regression: every binary links the standard library, and the notices named only the crates.
  const workflow = read(".github/workflows/release.yml");
  const app = workflow.slice(workflow.indexOf("\n  app:"), workflow.indexOf("\n  extension:"));
  const at = ["dtolnay/rust-toolchain@stable", "node scripts/crate-notices.mjs --std", "tauri-apps/tauri-action@"].map((step) => app.indexOf(step));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], at.join());
  // Never committed: the text depends on the toolchain.
  assert.equal(read(NOTICES).includes("[[ begin: Rust standard library notices ]]"), false);
});

test("regression: the Rust library notices are tried before a tag, after the committed file was checked", () => {
  // regression: --std first ran in the installer jobs, where one target can fail while the others publish.
  const licences = read(".github/workflows/licences.yml");
  const at = ["/.github/actions/crate-notices@", "repository: SeanHogg/builderforce-inference", "run: node scripts/crate-notices.mjs --std"].map((step) => licences.indexOf(step));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], at.join());
});

test("regression: a BUILD_ONLY entry that nothing uses any more stops the check", () => {
  // regression: EXCEPTIONS and UNREPORTED reported a stale entry, BUILD_ONLY kept it.
  const reported = BUILD_ONLY.map(({ crate, license }) => ({ name: crate, licenseId: license }));
  assert.deepEqual(buildOnlyProblems(reported), []);
  assert.match(buildOnlyProblems(reported.slice(1)).join(), new RegExp(`no MPL-2\\.0 crate ${BUILD_ONLY[0].crate} is reported any more`));
  assert.equal(buildOnlyProblems(reported.map((record) => ({ ...record, licenseId: "MIT" }))).length, BUILD_ONLY.length);
});

test("MPL-2.0 crates that only the build uses have no exception and are not in the notices", () => {
  const notices = read(NOTICES);
  for (const { crate } of BUILD_ONLY) {
    assert.equal(EXCEPTIONS.some((entry) => entry.crate === crate), false, crate);
    assert.equal(notices.includes(`\n  ${crate} `), false, crate);
  }
});

test("regression: the crates cargo-about does not report are in the notices, with all their texts", () => {
  // regression: security-framework is in the macOS app and stood nowhere.
  const notices = read(NOTICES);
  for (const { crate, version, license } of UNREPORTED) assert.ok(notices.includes(`\n  ${crate} ${version}  ${license}  (spawn)\n`), crate);
  assert.match(notices, /^security-framework 3\.7\.0: its THIRD_PARTY$/m);
  const table = [{ crate: "a", version: "1.0.0", license: "MIT" }];
  const packages = [{ name: "a", version: "1.0.0", license: "MIT OR Apache-2.0", source: "registry", manifest_path: "/a/Cargo.toml", authors: [], repository: null }];
  const [record] = unreportedRecords([], packages, table);
  assert.deepEqual([record.name, record.licenseId, record.found, record.artefact], ["a", "MIT", false, "spawn"]);
  assert.throws(() => unreportedRecords([{ name: "a", version: "1.0.0" }], packages, table), /cargo-about reports a 1\.0\.0 now/);
  assert.throws(() => unreportedRecords([], [{ ...packages[0], version: "2.0.0" }], table), /is not in Cargo\.lock any more/);
  assert.throws(() => unreportedRecords([], [{ ...packages[0], license: "GPL-3.0" }], table), /declares GPL-3\.0, not MIT/);
});

test("regression: a crate published without a licence file has its repository's text", () => {
  // regression: those crates had a template text and their authors' names instead of the copyright line.
  const notices = read(NOTICES);
  assert.equal(notices.includes("has no licence file. This is the standard text"), false);
  for (const holder of ["Copyright (c) 2016 Dropbox, Inc.", "Copyright (c) 2021 Bill Avery"]) assert.ok(notices.includes(holder), holder);
  for (const { file, sha256 } of UPSTREAM.filter((entry) => entry.file !== "objc2.txt")) {
    assert.equal(createHash("sha256").update(read(`scripts/crate-license-texts/${file}`)).digest("hex"), sha256, file);
  }
});

test("textTables: the shared entries of the crates we have, and our own", () => {
  const shared = {
    EXTRA_FILES: [{ crate: "a", version: "1" }, { crate: "b", version: "1" }],
    NOT_SHIPPED: [{ crate: "b", version: "1" }],
    UPSTREAM: [{ crates: ["a 1", "c 1"], file: "x" }, { crates: ["c 1"], file: "y" }],
  };
  const tables = textTables([{ name: "a", version: "1" }], shared, "/shared", [{ crates: ["d 1"], file: "z" }]);
  assert.deepEqual(tables.extra, [{ crate: "a", version: "1" }]);
  assert.deepEqual(tables.notShipped, []);
  assert.deepEqual(tables.upstream, [{ crates: ["a 1"], file: "x" }, { crates: ["d 1"], file: "z" }]);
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

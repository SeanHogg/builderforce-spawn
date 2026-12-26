#!/usr/bin/env node
// Writes THIRD_PARTY_NOTICES: every Rust crate compiled into the Spawn installers, with its licence text.
// Never edit that file by hand.
//
//   node scripts/crate-notices.mjs           write the file
//   node scripts/crate-notices.mjs --check   fail when it is not what Cargo.lock gives (CI)
//   node scripts/crate-notices.mjs --std     add the notices of the Rust library that rustc links in (release only, never committed)
//
// The rules (accepted licences, exceptions, how a text is found and printed) are builderforce-inference's
// scripts/crate-notices.mjs, crate-texts.mjs and rust-std-notices.mjs; this file holds only what is Spawn's own. CI runs it through that repo's shared
// crate-notices action, which brings the scripts and the pinned cargo-about (CARGO_ABOUT names the executable).
// Locally the scripts come from a checkout beside this one; BFI_REPO names another place.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const NOTICES = "THIRD_PARTY_NOTICES";

/** The targets release.yml builds installers for. */
export const TARGETS = ["x86_64-pc-windows-msvc", "aarch64-apple-darwin", "x86_64-apple-darwin"];

/**
 * MPL-2.0 crates that are not in the app on any of the TARGETS: Tauri's build script and macros use them, and wry on
 * Android, which we don't ship, compiles them in (wry → dom_query → cssparser, selectors → dtoa-short). cargo-about reads
 * their licence before it is known what is built in, so it has to be told; one that is built in after all fails as an
 * MPL-2.0 crate without an exception. This finds none of them (the check runs it, by the shared `cargoTree`):
 *   cargo tree --locked --edges normal,no-proc-macro --prefix none --format {p} -p spawn --target <target>
 */
export const BUILD_ONLY = ["cssparser", "dtoa-short", "selectors"].map((crate) => ({ crate, license: "MPL-2.0" }));

/**
 * Crates that ship under MPL-2.0: each entry covers that crate at these versions, as published on crates.io.
 * cssparser-macros is a macro crate: those are in no tree, and the shared rule keeps them in the list.
 */
export const EXCEPTIONS = [
  ["cssparser-macros", "0.7.1"],
  ["option-ext", "0.2.0"],
].map(([crate, version]) => ({
  crate,
  versions: [version],
  license: "MPL-2.0",
  reason: "MPL-2.0 covers only the files of this crate, and we ship it unmodified",
}));

/**
 * Libraries a crate carries inside it and does not declare, with their texts in `dir`. `crateVersion`: the version
 * whose copy was compared (by hash) with the published SDK; another version stops the script until that is done again.
 */
export const EMBEDDED = [
  {
    title: "Microsoft WebView2 Loader (Microsoft.Web.WebView2 1.0.3800.47), inside webview2-com-sys 0.39.1, Windows only",
    url: "https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47",
    crate: "webview2-com-sys",
    crateVersion: "0.39.1",
    texts: ["scripts/webview2-loader/LICENSE.txt", "scripts/webview2-loader/NOTICE.txt"],
  },
];

/**
 * Crates cargo builds into the app that cargo-about 0.9.3 leaves out of its report, with the licence we use each under.
 * bf-vault's keyring needs them on macOS. The shared `builtRecords` stops on one that is missing here.
 */
export const UNREPORTED = [
  { crate: "security-framework", version: "3.7.0", license: "MIT" },
  { crate: "security-framework-sys", version: "2.17.0", license: "MIT" },
];

const TEXTS_DIR = join(REPO, "scripts/crate-license-texts");
/** Licences of crates published without one, as the shared crate-license-texts/index.json. It adds to that list. */
export const UPSTREAM = JSON.parse(readFileSync(join(TEXTS_DIR, "index.json"), "utf8"));

const RULE = "-".repeat(78);
const text = (file) => readFileSync(join(REPO, file), "utf8").replaceAll("\r\n", "\n").trim();

/** The part of the file above the crates. */
export function intro(embedded = EMBEDDED, read = text) {
  return [
    "Third-party notices\n===================\n",
    "The Spawn installers contain the software below, compiled into the app. Each one's licence is reproduced",
    "in full, as it requires. Any copy of the app must keep this file and LICENSE.",
    ...embedded.flatMap(({ title, url, texts }) => ["", "", RULE, title, url, RULE, "", texts.map(read).join("\n\n")]),
    "",
  ].join("\n");
}

/** Embedded libraries whose crate is not at the version that was compared. */
export function embeddedProblems(records, embedded = EMBEDDED) {
  return embedded.flatMap(({ crate, crateVersion, title }) => {
    const versions = [...new Set(records.filter((record) => record.name === crate).map((record) => record.version))];
    return versions.join() === crateVersion ? [] : [`${crate} is ${versions.join(", ") || "not in the app"}, not ${crateVersion}: check again what it contains (${title})`];
  });
}

/** Third-party records only: a crate with no source is a local path, and ours when it is inside this repo. */
export function thirdParty(records, root = REPO) {
  const slashes = (path) => path.replaceAll("\\", "/").toLowerCase();
  const ours = `${slashes(root)}/`;
  return records.filter((record) => record.source || !slashes(record.manifest_path).startsWith(ours));
}

const label = (crate) => `${crate.name} ${crate.version}`;

/** Records for the UNREPORTED crates, from `cargo metadata`'s `packages`. Throws when the table no longer holds. */
export function unreportedRecords(records, packages, table = UNREPORTED) {
  return table.map(({ crate, version, license }) => {
    const found = packages.find((entry) => entry.name === crate && entry.version === version);
    if (!found) throw new Error(`${crate} ${version} is not in Cargo.lock any more: update UNREPORTED in scripts/crate-notices.mjs`);
    if (records.some((record) => label(record) === label(found))) throw new Error(`cargo-about reports ${crate} ${version} now: remove it from UNREPORTED in scripts/crate-notices.mjs`);
    if (!found.license?.split(/ OR |\//).includes(license)) throw new Error(`${crate} ${version} declares ${found.license}, not ${license}`);
    const { name, source, manifest_path, authors, repository } = found;
    return { name, version, source, manifest_path, authors, repository, artefact: "spawn", licenseId: license, text: "", sourcePath: null, found: false };
  });
}

/** BUILD_ONLY entries that cargo-about's whole report no longer has under that licence. */
export function buildOnlyProblems(reported, table = BUILD_ONLY) {
  return table.filter(({ crate, license }) => !reported.some((record) => record.name === crate && record.licenseId === license))
    .map(({ crate, license }) => `no ${license} crate ${crate} is reported any more: remove it from BUILD_ONLY in scripts/crate-notices.mjs`);
}

/** The shared tables (`crate-texts.mjs`) cut to the crates in `records`, and our own additions: what `completeTexts` takes. */
export function textTables(records, texts, sharedDir, upstream = UPSTREAM) {
  const names = new Set(records.map((record) => record.name));
  const labels = new Set(records.map(label));
  return {
    extra: texts.EXTRA_FILES.filter((entry) => names.has(entry.crate)),
    notShipped: texts.NOT_SHIPPED.filter((entry) => names.has(entry.crate)),
    upstream: [
      ...texts.UPSTREAM.map((entry) => ({ ...entry, crates: entry.crates.filter((crate) => labels.has(crate)) })).filter((entry) => entry.crates.length),
      ...upstream,
    ],
    readUpstream: (file) => readFileSync(join(existsSync(join(TEXTS_DIR, file)) ? TEXTS_DIR : sharedDir, file), "utf8"),
  };
}

/** builderforce-inference's repo root: the shared action's own download in CI, else the checkout beside this one. */
export function sharedRoot(env = process.env) {
  if (env.BFI_REPO) return resolve(env.BFI_REPO);
  if (env.GITHUB_ACTION_PATH) return resolve(env.GITHUB_ACTION_PATH, "../../..");
  return resolve(REPO, "../builderforce-inference");
}

function run(command, args) {
  const r = spawnSync(command, args, { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${r.status}`);
  return r.stdout;
}

/** What cargo builds into the app, as the shared script's records: cargo-about's report, completed and checked by cargo tree. */
function collect(shared) {
  const cargoAbout = process.env.CARGO_ABOUT || "cargo-about";
  const version = run(cargoAbout, ["--version"]).trim().split(/\s+/).pop();
  if (version !== shared.CARGO_ABOUT_VERSION) throw new Error(`cargo-about ${version} found, ${shared.CARGO_ABOUT_VERSION} needed`);
  const tmp = mkdtempSync(join(tmpdir(), "crate-notices-"));
  try {
    const config = join(tmp, "about.toml");
    const report = join(tmp, "report.json");
    writeFileSync(config, shared.aboutConfig(readFileSync(join(sharedRoot(), "scripts/crate-licenses.toml"), "utf8"), [...EXCEPTIONS, ...BUILD_ONLY]));
    const targets = TARGETS.flatMap((target) => ["--target", target]);
    run(cargoAbout, ["generate", "--format", "json", "--locked", "--fail", "-c", config, "-m", join(REPO, "spawn/src-tauri/Cargo.toml"), ...targets, "-o", report]);
    const records = shared.recordsOf(JSON.parse(readFileSync(report, "utf8")), "spawn");
    const stale = buildOnlyProblems(records);
    if (stale.length) throw new Error(stale.join("\n"));
    const { packages } = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1"]));
    return shared.builtRecords([...records, ...unreportedRecords(records, packages)], shared.cargoTree({ crate: "spawn", targets: TARGETS }, { cwd: REPO }));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const sharedScript = (file) => import(pathToFileURL(join(sharedRoot(), "scripts", file)).href);

/** Adds the library notices of the toolchain that builds the app. The shared script puts them in its own repo's file first. */
async function addStd() {
  run(process.execPath, [join(sharedRoot(), "scripts/rust-std-notices.mjs"), "add"]);
  const { splitStd, withStd } = await sharedScript("rust-std-notices.mjs");
  const { section } = splitStd(readFileSync(join(sharedRoot(), NOTICES), "utf8"));
  writeFileSync(join(REPO, NOTICES), withStd(readFileSync(join(REPO, NOTICES), "utf8"), `${section}\n`));
  console.log(`Rust standard library notices: ${section.length} characters added to ${NOTICES}`);
}

async function main() {
  if (process.argv.includes("--std")) return addStd();
  const [shared, texts] = await Promise.all([sharedScript("crate-notices.mjs"), sharedScript("crate-texts.mjs")]);
  const collected = collect(shared);
  const ours = thirdParty(collected);
  const { records, problems } = texts.completeTexts(ours, textTables(ours, texts, join(sharedRoot(), "scripts/crate-license-texts")));
  problems.unshift(...shared.exceptionProblems(collected, EXCEPTIONS), ...embeddedProblems(collected));
  if (problems.length) throw new Error(`crate licences:\n  - ${problems.join("\n  - ")}`);
  const next = shared.withSection(intro(), shared.renderSection(records, { exceptions: EXCEPTIONS }));
  const unfilled = texts.placeholdersIn(next);
  if (unfilled.length) throw new Error(`${NOTICES} has template lines without a name: ${unfilled.join(" | ")}`);
  const file = join(REPO, NOTICES);
  if (!process.argv.includes("--check")) writeFileSync(file, next);
  else if (next !== readFileSync(file, "utf8").replaceAll("\r\n", "\n")) throw new Error(`${NOTICES} does not match Cargo.lock: run node scripts/crate-notices.mjs and commit the result`);
  console.log(`crate notices: ok (${records.length} crate texts, ${next.length} characters)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}

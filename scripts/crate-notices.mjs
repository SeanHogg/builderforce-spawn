#!/usr/bin/env node
// Writes THIRD_PARTY_NOTICES: every Rust crate compiled into the Spawn installers, with its licence text.
// Never edit that file by hand.
//
//   node scripts/crate-notices.mjs           write the file
//   node scripts/crate-notices.mjs --check   fail when it is not what Cargo.lock gives (CI)
//
// The rules (accepted licences, exceptions, how a text is found and printed) are builderforce-inference's
// scripts/crate-notices.mjs; this file holds only what is Spawn's own. CI runs it through that repo's shared
// crate-notices action, which brings the scripts and the pinned cargo-about (CARGO_ABOUT names the executable).
// Locally the scripts come from a checkout beside this one; BFI_REPO names another place.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const NOTICES = "THIRD_PARTY_NOTICES";

/** The targets release.yml builds installers for. */
export const TARGETS = ["x86_64-pc-windows-msvc", "aarch64-apple-darwin", "x86_64-apple-darwin"];

/** Crates that ship under MPL-2.0: each entry covers that crate at these versions, as published on crates.io. */
export const EXCEPTIONS = [
  ["cssparser", "0.37.0"],
  ["cssparser-macros", "0.7.1"],
  ["dtoa-short", "0.3.5"],
  ["option-ext", "0.2.0"],
  ["selectors", "0.38.0"],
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

/** cargo-about's report on the app crate, as the shared script's records. */
function collect(shared) {
  const cargoAbout = process.env.CARGO_ABOUT || "cargo-about";
  const version = run(cargoAbout, ["--version"]).trim().split(/\s+/).pop();
  if (version !== shared.CARGO_ABOUT_VERSION) throw new Error(`cargo-about ${version} found, ${shared.CARGO_ABOUT_VERSION} needed`);
  const tmp = mkdtempSync(join(tmpdir(), "crate-notices-"));
  try {
    const config = join(tmp, "about.toml");
    const report = join(tmp, "report.json");
    writeFileSync(config, shared.aboutConfig(readFileSync(join(sharedRoot(), "scripts/crate-licenses.toml"), "utf8"), EXCEPTIONS));
    const targets = TARGETS.flatMap((target) => ["--target", target]);
    run(cargoAbout, ["generate", "--format", "json", "--locked", "--fail", "-c", config, "-m", join(REPO, "spawn/src-tauri/Cargo.toml"), ...targets, "-o", report]);
    return shared.recordsOf(JSON.parse(readFileSync(report, "utf8")), "spawn");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const shared = await import(pathToFileURL(join(sharedRoot(), "scripts/crate-notices.mjs")).href);
  const records = collect(shared);
  const problems = [...shared.exceptionProblems(records, EXCEPTIONS), ...embeddedProblems(records)];
  if (problems.length) throw new Error(`crate licences:\n  - ${problems.join("\n  - ")}`);
  // A trailing blank in cargo-about's BSD template hides its "<year> <owner>" line from the shared script.
  const textOf = (record) => shared.noticeText({ ...record, text: record.text.replace(/[ \t]+$/gm, "") });
  const next = shared.withSection(intro(), shared.renderSection(thirdParty(records), { exceptions: EXCEPTIONS, textOf }));
  const file = join(REPO, NOTICES);
  if (!process.argv.includes("--check")) writeFileSync(file, next);
  else if (next !== readFileSync(file, "utf8").replaceAll("\r\n", "\n")) throw new Error(`${NOTICES} does not match Cargo.lock: run node scripts/crate-notices.mjs and commit the result`);
  console.log(`crate notices: ok (${records.length} crate uses, ${next.length} characters)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}

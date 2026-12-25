# builderforce-spawn

## Direction (2026-11-27)

Spawn is moving to a Roblox project type backed by a VS Code extension. Synapse's Code-OSS build packages that extension. This repository contains the extension source, the Roblox Studio bridge and the legacy desktop app used during the transition.


> Part of [Builderforce open source](https://builderforce.ai/open-source): the MIT projects Builderforce.ai is built on.

**Spawn** builds Roblox games through the editor and the Roblox Studio bridge.

## Layout

| Path | What |
|---|---|
| [`extension/`](extension/README.md) | Spawn VS Code extension and VSIX build |
| `spawn/` | Legacy Tauri app and the webview assets reused by the extension |
| `crates/bf-roblox` | Roblox Studio bridge |
| `crates/bf-cloud`, `crates/bf-vault` | Local platform client and credential storage for the legacy app |

The VS Code extension gets its platform session from the Builderforce extension.

## Build

See the [Spawn extension build instructions](extension/README.md) for the VSIX. Build the legacy Rust workspace with Cargo.

```sh
cargo build --workspace
```

History was extracted from `SeanHogg/Builderforce.ai` (`desktop/`).

## License

MIT © 2026 Sean Hogg. You may use, change and sell this code. Any copy, or substantial part of it, must keep the copyright notice and permission notice in [LICENSE](./LICENSE).

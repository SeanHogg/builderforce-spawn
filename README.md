# builderforce-spawn

## Retired (2026-11-27)

The Spawn desktop app is no longer developed or released. Roblox support will return as a project type in the Builderforce editor (the VS Code extension). The `bf-roblox` crate is kept here as the reference for that work. The release workflow was removed.


> Part of [Builderforce open source](https://builderforce.ai/open-source): the MIT projects Builderforce.ai is built on.

**Spawn** — build Roblox games by talking. A desktop app plus a Roblox Studio bridge.

## Layout

| Path | What |
|---|---|
| `spawn/` | Spawn desktop app (Tauri: `src-tauri/`, `ui/`) |
| `crates/bf-roblox` | Roblox Studio bridge |

`bf-cloud` (builderforce.ai sign-in and API client) comes from [builderforce-inference](https://github.com/SeanHogg/builderforce-inference) as a git dependency.

## Build

```sh
cargo build --workspace
```

History was extracted from `SeanHogg/Builderforce.ai` (`desktop/`).

## License

MIT

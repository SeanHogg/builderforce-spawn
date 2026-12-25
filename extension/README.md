# Spawn extension (developer notes)

Spawn, the Roblox game builder, as an extension for Synapse. It reuses the Tauri app's window
(`../spawn/ui`) and its Studio plugin (`../crates/bf-roblox/plugin/SpawnPlugin.lua`) unchanged.
Neither file is duplicated in git: `scripts/copy-assets.mjs` copies them into `media/` (ignored)
on every build.

| File | Job |
|---|---|
| `src/bridge.ts` | Loopback long-poll server the Studio plugin talks to (port of `bridge.rs`). |
| `src/plugin.ts` | Writes `SpawnPlugin.lua` into Studio's plugins folder (port of `plugin.rs`). |
| `src/build.ts` | One build: snapshot, then `/api/spawn/build`, then apply ops (port of `build.rs`). |
| `src/spawnClient.ts` | Typed client for `/api/spawn/account` and `/api/spawn/build`. |
| `src/commands.ts` | The handlers behind the window's `invoke(cmd, args)` calls (same names and shapes as the Tauri commands). |
| `src/webviewHtml.ts`, `src/view.ts` | The webview: `window.__TAURI__.core.invoke` is shimmed to a `postMessage` RPC. |
| `src/builderforceApi.ts` | Vendored types of the Builderforce extension's API, plus `getBuilderforceApi()`. |

Sign-in, sign-out and the tenant token all come from the Builderforce extension
(`builderforce.builderforce-ai`, an `extensionDependencies` entry); Spawn holds no credentials.
`builderforceApi.ts` must stay identical to
`Builderforce.ai/clients/vscode/src/api/builderforceApiTypes.ts`.

The bridge keeps its port and key in `~/.builderforce/spawn/bridge.json` (`SPAWN_HOME` overrides
the folder), the same file the Tauri app uses, so the two cannot run side by side.

```
npm install
npm test            # vitest
npm run build       # copies the assets, bundles to out/extension.js
npm run package     # .vsix (the release workflow passes the version)
```

Strings: `package.nls*.json` for the manifest, `l10n/bundle.l10n*.json` for `vscode.l10n.t`, in
en, de, es, fr and zh-cn. The window's own strings live in `../spawn/ui/js/locales`.

## License

MIT © 2026 Sean Hogg. You may use, change and sell this code. Any copy, or substantial part of it, must keep the copyright notice and permission notice in [LICENSE](../LICENSE) (`scripts/copy-assets.mjs` copies it into the `.vsix`).

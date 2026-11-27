/**
 * Turns the existing Tauri window (`spawn/ui/index.html`, copied to `media/ui` at build time) into
 * a VS Code webview page, without editing it: its two asset URLs are rewritten to webview URIs,
 * a nonce CSP is added, and a tiny script defines `window.__TAURI__.core.invoke` as a
 * `postMessage` RPC to the extension host, so the UI's own code runs as is.
 */

/** The RPC the shim speaks: the window posts a request, the host answers with the same id. */
export interface RpcRequest {
  type: "spawn:rpc";
  id: number;
  cmd: string;
  args: Record<string, unknown>;
}

export type RpcReply =
  | { type: "spawn:rpc-result"; id: number; ok: true; result: unknown }
  | { type: "spawn:rpc-result"; id: number; ok: false; error: { code: string; message: string } };

/** Runs before the UI's module script (module scripts are deferred). */
export const SHIM_SOURCE = `(() => {
  const host = acquireVsCodeApi();
  const pending = new Map();
  let seq = 0;
  window.addEventListener("message", (event) => {
    const reply = event.data;
    if (!reply || reply.type !== "spawn:rpc-result") return;
    const call = pending.get(reply.id);
    if (!call) return;
    pending.delete(reply.id);
    if (reply.ok) call.resolve(reply.result); else call.reject(reply.error);
  });
  window.__TAURI__ = {
    core: {
      invoke: (cmd, args) => new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        host.postMessage({ type: "spawn:rpc", id, cmd, args: args || {} });
      }),
    },
  };
})();`;

export interface HtmlOptions {
  nonce: string;
  cspSource: string;
  /** Maps a path relative to `ui/` (`app.css`, `js/app.js`) to its webview URI. */
  assetUri(relative: string): string;
}

export function contentSecurityPolicy(nonce: string, cspSource: string): string {
  return [
    "default-src 'none'",
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}' ${cspSource}`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
    "connect-src 'none'",
  ].join("; ");
}

export function renderWebviewHtml(indexHtml: string, opts: HtmlOptions): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(opts.nonce, opts.cspSource)}" />`;
  const shim = `<script nonce="${opts.nonce}">${SHIM_SOURCE}</script>`;
  return indexHtml
    .replace(/<head>/i, `<head>\n    ${csp}\n    ${shim}`)
    .replace(/href="(app\.css)"/, (_m, rel: string) => `href="${opts.assetUri(rel)}"`)
    .replace(/<script type="module" src="(js\/app\.js)"><\/script>/, (_m, rel: string) =>
      `<script type="module" nonce="${opts.nonce}" src="${opts.assetUri(rel)}"></script>`);
}

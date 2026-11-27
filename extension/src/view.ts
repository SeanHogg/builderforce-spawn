/** The Spawn webview view: hosts the existing window and answers its `invoke` calls. */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as vscode from "vscode";
import { toUiError, type CommandHandler } from "./commands";
import { renderWebviewHtml, type RpcReply, type RpcRequest } from "./webviewHtml";

export const VIEW_ID = "spawn.view";

export class SpawnViewProvider implements vscode.WebviewViewProvider {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly handlers: Record<string, CommandHandler>,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((message: unknown) => void this.answer(view.webview, message));
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const index = vscode.Uri.joinPath(media, "ui", "index.html");
    let source: string;
    try {
      source = fs.readFileSync(index.fsPath, "utf8");
    } catch {
      const failed = vscode.l10n.t("Spawn could not load its window. Reinstall the Spawn extension.");
      return `<!doctype html><html><body><p>${failed}</p></body></html>`;
    }
    return renderWebviewHtml(source, {
      nonce: crypto.randomBytes(16).toString("base64"),
      cspSource: webview.cspSource,
      assetUri: (relative) => webview.asWebviewUri(vscode.Uri.joinPath(media, "ui", relative)).toString(),
    });
  }

  private async answer(webview: vscode.Webview, message: unknown): Promise<void> {
    const request = message as Partial<RpcRequest> | null;
    if (!request || request.type !== "spawn:rpc" || typeof request.id !== "number" || typeof request.cmd !== "string") return;
    const handler = Object.hasOwn(this.handlers, request.cmd) ? this.handlers[request.cmd] : undefined;
    let reply: RpcReply;
    try {
      if (!handler) throw new Error(`unknown command ${request.cmd}`);
      const result = await handler(request.args ?? {});
      reply = { type: "spawn:rpc-result", id: request.id, ok: true, result: result ?? null };
    } catch (e) {
      reply = { type: "spawn:rpc-result", id: request.id, ok: false, error: toUiError(e) };
    }
    await webview.postMessage(reply);
  }
}

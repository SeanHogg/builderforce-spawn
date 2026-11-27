/** The bridge's HTTP plumbing: reading a request body, and probing for a Spawn already serving. */
import * as http from "node:http";

export const TOKEN_HEADER = "x-spawn-token";
export const PROBE_TIMEOUT_MS = 1_000;
/** How long an oversized upload is let finish (and discarded) so the 413 reaches the sender. */
const DRAIN_MS = 5_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export const TOO_LARGE = Symbol("too-large");

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Is a live Spawn answering on `port` with `token`? Probes `GET /health` (never `/poll`, which would
 * take the peer's queued jobs and mark the plugin connected). Both bridges check the key first and
 * then answer an unknown route 404, so 200 or 404 is our live peer; 401/403 is a different key, and
 * a refusal, a timeout or anything else is a dead peer. A foreign server that answers 404 to
 * everything would pass that test alone, so the peer must ALSO refuse a deliberately wrong key
 * with 401: only a server that checks the key first is ours.
 */
export async function peerAlive(port: number, token: string, timeoutMs: number): Promise<boolean> {
  const withKey = await probeStatus(port, token, timeoutMs);
  if (withKey !== 200 && withKey !== 404) return false;
  return (await probeStatus(port, `${token}-wrong`, timeoutMs)) === 401;
}

/** The HTTP status `GET /health` answers with `token`, or undefined on a refusal, error or timeout. */
function probeStatus(port: number, token: string, timeoutMs: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    // `agent: false`: a one-off socket, so a probe never leaves a pooled connection to a server that later goes away.
    const req = http.request({ host: "127.0.0.1", port, path: "/health", agent: false, headers: { [TOKEN_HEADER]: token, connection: "close" } }, (res) => {
      res.destroy();
      resolve(res.statusCode);
    });
    const timer = setTimeout(() => { req.destroy(); resolve(undefined); }, timeoutMs);
    // A failed probe IS the answer (nothing is serving); the caller treats it as a dead peer.
    req.on("error", () => resolve(undefined));
    req.on("close", () => clearTimeout(timer));
    req.end();
  });
}

/**
 * The request body as JSON; `undefined` when unreadable, {@link TOO_LARGE} past the 4 MB cap.
 * An oversized body is discarded as it arrives (never buffered, never destroyed mid-upload) and
 * the verdict is returned once the sender is done or {@link DRAIN_MS} passed, so the 413 that
 * follows reaches a sender that is still writing instead of meeting a reset socket.
 */
export function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
        return;
      }
      tooLarge = true;
      chunks.length = 0;
      setTimeout(() => resolve(TOO_LARGE), DRAIN_MS).unref();
    });
    req.on("end", () => {
      if (tooLarge) return resolve(TOO_LARGE);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(undefined);
      }
    });
    const gone = () => resolve(tooLarge ? TOO_LARGE : undefined);
    req.on("error", gone);
    req.on("close", gone);
  });
}

// The OAuth loopback listener (RFC 8252): one request on 127.0.0.1 at a random port, state checked, then closed. The
// browser's request is held until the plug-in has finished (token exchange and install registration, at most 30 s), then
// answered with a 302 to the web app's done page (decision 198, LLD UC-PLG-001 step 6, connectors/ai-plugin.md §1a).
import { execFile } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";

/** The fixed values the done page reads from its URL (connectors/ai-plugin.md §1a). */
export type DoneResult = "connected" | "cancelled" | "failed";
export type DoneReason = "sign_in" | "registration" | "install_limit" | "timeout";
export interface Done {
  result: DoneResult;
  /** Only with `failed`. */
  reason?: DoneReason;
  /** The tool this page was for, and the next tool the browser opens for (setup, decision 196). */
  tool?: string;
  next?: string;
}

export interface Callback {
  code?: string;
  error?: string;
  /** Sends the held browser request on to the done page. Only the first call counts; with no browser waiting it does nothing. */
  reply(d: Done): void;
  /** True once the hold cap ran out and the browser was already sent to the done page with `failed` and `timeout`. */
  expired(): boolean;
  /**
   * Stops the hold cap so the plug-in's own reply is the one the browser gets. False when the cap already ran out (the
   * browser was sent to the timeout page): the caller must then not keep the install.
   */
  claim(): boolean;
}

/** Longest time the browser's request is held while the plug-in finishes (UC-PLG-001 step 6). */
export const HOLD_MS = 30_000;

const TOOL_ID = /^[a-z_]{1,32}$/;

/** `{webBase}/connect-device/done?result=...[&reason=...][&tool=...][&next=...]`; only the fixed values are ever written. */
export function doneUrl(webBase: string, d: Done): string {
  const u = new URL("/connect-device/done", webBase);
  u.searchParams.set("result", d.result);
  if (d.result === "failed" && d.reason) u.searchParams.set("reason", d.reason);
  if (d.tool && TOOL_ID.test(d.tool)) u.searchParams.set("tool", d.tool);
  if (d.next && TOOL_ID.test(d.next)) u.searchParams.set("next", d.next);
  return u.toString();
}

/** Opens the URL in the person's browser. Resolves false when no browser could be started (the caller shows the URL). */
export function openBrowser(url: string): Promise<boolean> {
  const [cmd, args]: [string, string[]] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  return new Promise((resolve) => {
    // an opener that is still running after 3 s has started a browser (some stay until it closes)
    const early = setTimeout(() => resolve(true), 3_000);
    try {
      execFile(cmd, args, { timeout: 10_000 }, (err) => {
        clearTimeout(early);
        resolve(!err);
      });
    } catch {
      clearTimeout(early);
      resolve(false);
    }
  });
}

export function waitForCallback(port: number, state: string, o: { webBase: string; timeoutMs?: number; holdMs?: number; tag?: Pick<Done, "tool" | "next"> }): Promise<Callback> {
  const timeoutMs = o.timeoutMs ?? 300_000;
  const holdMs = o.holdMs ?? HOLD_MS;
  return new Promise((resolve) => {
    let held: ServerResponse | undefined;
    let settled = false;
    let answered = false;
    let capped = false;
    let holdTimer: NodeJS.Timeout | undefined;
    const reply = (d: Done): void => {
      if (answered) return;
      answered = true;
      if (holdTimer) clearTimeout(holdTimer);
      const res = held;
      held = undefined;
      if (res && !res.writableEnded) res.writeHead(302, { Location: doneUrl(o.webBase, { ...o.tag, ...d }), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close" }).end();
      // close() alone waits for a browser's kept-alive connection, which would keep the helper process running
      srv.closeAllConnections();
    };
    const srv = createServer((req, res) => {
      const u = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (settled || req.method !== "GET" || u.pathname !== "/callback") {
        res.writeHead(404, { Connection: "close" }).end();
        return;
      }
      settled = true;
      clearTimeout(timer);
      srv.close(); // no new connections; this request stays open until reply()
      held = res;
      const claim = (): boolean => {
        if (capped) return false;
        if (holdTimer) clearTimeout(holdTimer);
        return true;
      };
      const cb = (fields: { code?: string; error?: string }): Callback => ({ ...fields, reply, expired: () => capped, claim });
      if (u.searchParams.get("state") !== state) {
        reply({ result: "failed", reason: "sign_in" });
        resolve(cb({ error: "state_mismatch" }));
        return;
      }
      holdTimer = setTimeout(() => {
        capped = true;
        reply({ result: "failed", reason: "timeout" });
      }, holdMs);
      const code = u.searchParams.get("code");
      const error = u.searchParams.get("error");
      resolve(cb({ ...(code ? { code } : {}), ...(error ? { error } : {}) }));
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      answered = true;
      srv.close();
      srv.closeAllConnections();
      resolve({ error: "timeout", reply: () => undefined, expired: () => false, claim: () => false });
    }, timeoutMs);
    srv.on("error", () => {
      if (settled) return;
      settled = true;
      answered = true;
      clearTimeout(timer);
      srv.close();
      resolve({ error: "listen_failed", reply: () => undefined, expired: () => false, claim: () => false });
    });
    srv.listen(port, "127.0.0.1");
  });
}

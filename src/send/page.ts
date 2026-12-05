// A page for the person, served on this computer only (src/send is the one network module). 127.0.0.1, a port the OS picks,
// its own Host and Origin, one answer, then it closes. What the page says and changes is the caller's.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface PageRequest {
  method: string;
  path: string;
  host: string;
  body?: string;
}

export interface PageAnswer {
  status: number;
  html: string;
  /** The person has answered: the page closes. */
  done: boolean;
}

export type PageEnd = "answered" | "timeout" | "no_browser" | "failed";

/** As long as Connect's page waits. */
export const PAGE_MS = 300_000;
const BODY_MAX = 65_536;

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  // the address is a secret: it goes to this page only. `no-referrer` would make the form's own Origin "null"
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  Connection: "close",
};

function reply(res: ServerResponse, status: number, html = ""): void {
  if (!res.writableEnded && !res.destroyed) res.writeHead(status, HEADERS).end(html);
}

/** Undefined: too big, or the request was cut off. */
async function bodyOf(req: IncomingMessage): Promise<string | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  try {
    for await (const part of req as AsyncIterable<Buffer>) {
      if ((size += part.length) <= BODY_MAX) parts.push(part); // the rest is read and dropped, so the answer arrives
    }
  } catch {
    return undefined;
  }
  return size > BODY_MAX ? undefined : Buffer.concat(parts).toString("utf8");
}

/** `path`: the page's secret address. `open`: gets the whole address; false means no browser could be started. */
export function servePage(answer: (req: PageRequest, ownHost: string) => Promise<PageAnswer> | PageAnswer, path: string, o: { timeoutMs?: number; open: (url: string) => unknown }): Promise<PageEnd> {
  return new Promise((resolve) => {
    let own = "";
    let answering = 0;
    let late = false;
    let ended = false;
    const end = (how: PageEnd): void => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      srv.close();
      srv.closeAllConnections(); // a kept-alive connection would keep this process running
      resolve(how);
    };
    const on = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const host = req.headers.host ?? "";
      if (host !== own || req.url !== path) return reply(res, 404);
      const post = req.method === "POST";
      if (!post && req.method !== "GET") return reply(res, 405);
      // the form's own answer only: a browser names where a form was sent from
      const site = req.headers["sec-fetch-site"];
      if (post && (req.headers.origin !== `http://${own}` || (site !== undefined && site !== "same-origin"))) return reply(res, 403);
      const body = post ? await bodyOf(req) : "";
      if (body === undefined) return reply(res, 413);
      answering++; // from here on the answer is finished, also when the time is over
      try {
        const a = await answer({ method: req.method ?? "", path, host, body }, own);
        if (a.done) res.on("close", () => end("answered"));
        reply(res, a.status, a.html);
        if (a.done && res.destroyed) end("answered");
      } finally {
        answering--;
        if (late && answering === 0) res.on("close", () => end("timeout"));
      }
    };
    const srv = createServer((req, res) => void on(req, res).catch(() => reply(res, 500)));
    const timer = setTimeout(() => {
      late = true;
      if (answering === 0) end("timeout");
    }, o.timeoutMs ?? PAGE_MS);
    srv.on("error", () => end("failed"));
    srv.listen(0, "127.0.0.1", () => {
      own = `127.0.0.1:${(srv.address() as AddressInfo).port}`;
      void (async () => {
        try {
          if ((await o.open(`http://${own}${path}`)) === false) end("no_browser");
        } catch {
          end("no_browser");
        }
      })();
    });
  });
}

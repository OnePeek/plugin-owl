// The choices page: the fallback when the question box fails. Pure: the one network module (src/send) serves it on this
// computer only. It shows folder names, never chat contents, and changes only what the person clicks (AIP-B6). The secret
// in its address works for one page view's answer, once.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { projectOf, reposInside, type Project } from "./key.js";
import { allChoices, choiceOf, setChoice } from "./choices.js";
import { Box } from "../state/store.js";
import { plainName } from "./key.js";
import type { Paths } from "../paths.js";

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const doc = (body: string): string => `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>OnePeek Owl projects</title><main><h1>Projects</h1>${body}</main>`;

/** The rows: this project, the repositories inside it, and every project a choice was made for. */
export function pageRows(box: Box, cwd: string, home?: string): Project[] {
  const here = projectOf(cwd, home);
  const inside = here?.kind === "folder" ? reposInside(here.path).flatMap((p) => projectOf(p, home) ?? []) : [];
  const rows = [...(here ? [here] : []), ...inside, ...allChoices(box).map(({ key, name, path, kind }) => ({ key, name, path, kind }))];
  return rows.filter((r, i) => rows.findIndex((x) => x.key === r.key) === i);
}

export class ChoicesPage {
  readonly secret = randomBytes(24).toString("base64url");
  private used = false;
  constructor(private readonly paths: Paths, private readonly rows: Project[], private readonly now: () => number = Date.now) {}

  /** `host`: the request's Host header; only `127.0.0.1` with the listener's own port is answered. */
  handle(req: { method: string; path: string; host: string; body?: string }, ownHost: string): { status: number; html: string; done: boolean } {
    const gone = (status: number): { status: number; html: string; done: boolean } => ({ status, html: doc("<p>This page is no longer open.</p>"), done: false });
    if (req.host !== ownHost || this.used || !same(req.path, `/${this.secret}`)) return gone(404);
    const box = Box.open(this.paths); // again for each request: a disconnect or a consent No closes the page
    if (!box) return gone(410);
    if (req.method === "GET") {
      const row = (r: Project, i: number): string => `<p><label><input type="checkbox" name="p${i}"${choiceOf(box, r.key)?.included ? " checked" : ""}> ${esc(plainName(r.name))}</label><br><small>${esc(r.path)}</small></p>`;
      return { status: 200, html: doc(`<p>Owl asks and sends only in the projects ticked here.</p><form method="post">${this.rows.map(row).join("")}<button>Save</button></form>`), done: false };
    }
    if (req.method !== "POST") return gone(405);
    this.used = true;
    const form = new URLSearchParams(req.body ?? "");
    this.rows.forEach((r, i) => {
      const want = form.get(`p${i}`) === "on";
      const was = choiceOf(box, r.key);
      if (was ? was.included !== want || !was.answered : want) setChoice(box, r, want, this.now());
    });
    return { status: 200, html: doc("<p>Saved. You can close this page.</p>"), done: true };
  }
}

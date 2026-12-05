// The choices page: the fallback when the question box fails. Pure: the one network module (src/send) serves it on this
// computer only. It shows folder names, never chat contents, and changes only what the person clicks (AIP-B6). The secret
// in its address works for one page view's answer, once.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { projectOf, reposInside, type Project } from "./key.js";
import { allChoices, choiceOf, endYes, renameChoice, setChoice, shownLabel, yesMayStand } from "./choices.js";
import { checkLabel } from "./label.js";
import { Box, stopAll, type Binding } from "../state/store.js";
import { plainName } from "./key.js";
import type { Paths } from "../paths.js";

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]; // bytes: a letter can be more than one
  return x.length === y.length && timingSafeEqual(x, y);
};
const doc = (body: string): string => `<!doctype html><meta charset="utf-8"><meta name="referrer" content="same-origin"><title>OnePeek Owl projects</title><main><h1>Projects</h1>${body}</main>`;

/** A typed project name that fails the label rules (LLD 4c): the old name stays. */
export const BAD_NAME = "A name was not changed: a name has 1 to 60 characters, no control characters, no / or \\, and is not only dots.";

/** The page after the answer. */
export const done = (text: string): string => doc(`<p>${esc(text)}</p>`);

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
  /** What each tab was shown: the choice of every row, as its `rev`. */
  private readonly views: (string | undefined)[][] = [];
  constructor(private readonly paths: Paths, private readonly rows: Project[], private readonly now: () => number = Date.now, private readonly who?: Binding) {}

  /** Someone else, or another install, is signed in now: these rows are not theirs. */
  private changed(box: Box): boolean {
    return this.who !== undefined && (box.who.accountId !== this.who.accountId || box.who.installId !== this.who.installId);
  }

  /** `host`: the request's Host header; only `127.0.0.1` with the listener's own port is answered. */
  handle(req: { method: string; path: string; host: string; body?: string }, ownHost: string): { status: number; html: string; done: boolean } {
    const gone = (status: number): { status: number; html: string; done: boolean } => ({ status, html: doc("<p>This page is no longer open.</p>"), done: false });
    if (req.host !== ownHost || this.used || !same(req.path, `/${this.secret}`)) return gone(404);
    const box = Box.open(this.paths); // again for each request: a disconnect or a consent No closes the page
    if (!box || this.changed(box)) return gone(410);
    if (req.method === "GET") {
      const now = this.rows.map((r) => choiceOf(box, r.key));
      const view = this.views.push(now.map((c) => c?.rev)) - 1;
      // an included project can be renamed here (LLD 4c "Project label"); the new name goes in the next heartbeat
      const name = (c: (typeof now)[number], i: number): string => (c?.included ? `<br><label>Name <input type="text" name="n${i}" maxlength="60" value="${esc(shownLabel(c))}"></label>` : "");
      const row = (r: Project, i: number): string => `<p><label><input type="checkbox" name="p${i}"${now[i]?.included ? " checked" : ""}> ${esc(plainName(r.name))}</label>${name(now[i], i)}<br><small>${esc(r.path)}</small></p>`;
      return { status: 200, html: doc(`<p>Owl asks and sends only in the projects ticked here.</p><form method="post"><input type="hidden" name="view" value="${view}">${this.rows.map(row).join("")}<button>Save</button></form>`), done: false };
    }
    if (req.method !== "POST") return gone(405);
    this.used = true;
    const form = new URLSearchParams(req.body ?? "");
    const view = this.views[Number(form.get("view") ?? NaN)];
    let failed: unknown;
    let badName = false;
    this.rows.forEach((r, i) => {
      const typed = form.get(`n${i}`);
      if (typed !== null) {
        const c = choiceOf(box, r.key);
        const label = checkLabel(typed);
        if (!label) badName = true; // the name stays as it was
        else if (c?.included && view?.[i] === c.rev && label !== shownLabel(c)) {
          try {
            renameChoice(box, r.key, label, this.now());
          } catch (e) {
            failed = e;
          }
        }
      }
      const want = form.get(`p${i}`) === "on";
      const was = choiceOf(box, r.key);
      if (want && (!view || view[i] !== was?.rev)) return; // chosen since this tab was opened: a No stays
      if (!(was ? was.included !== want || !was.answered : want)) return;
      try {
        setChoice(box, r, want, this.now());
      } catch (e) {
        failed = e; // told; the other rows still count
        const c = choiceOf(box, r.key);
        if (!want && yesMayStand(box, r.key) && c?.rev === was?.rev && !endYes(box, r.key, was?.ref)) stopAll(this.paths);
      }
    });
    if (failed) throw failed;
    return { status: 200, html: done(badName ? `Saved. ${BAD_NAME}` : "Saved. You can close this page."), done: true };
  }
}

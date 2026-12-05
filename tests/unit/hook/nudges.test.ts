// Owl v4 nudges and the git email question through the hook (LLD 4e "Nudges", "Git email"; decisions 1046, 1053, 1055).
// Session start, connected: one line from the helper's status file, only when its counts were made from the current
// session mark. Not connected: the "isn't connected" line once per server day, the browser start only with a display.
// The email question: once per server day per project, never on a Not-now day, never in plan mode, up to 3 addresses
// (GitHub ones first, then this Mac's defaults) and Not now; Owl keeps no address. Invented data only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { noteServerClock } from "../../../src/ask/clock.js";
import { emailNotNowDir, emailSetDir, saveEmailOffer } from "../../../src/ask/email.js";
import { statusFile } from "../../../src/helper/heartbeat.js";
import { sessionMark } from "../../../src/helper/since.js";
import { onAsk } from "../../../src/hook/ask.js";
import { handle } from "../../../src/hook/enqueue.js";
import { pathsFor, type Paths } from "../../../src/paths.js";
import { markChoiceSent, setChoice } from "../../../src/project/choices.js";
import { projectOf } from "../../../src/project/key.js";
import { HEADER } from "../../../src/project/question.js";
import { macAddresses } from "../../../src/run/input.js";
import { Box, noEmailDir, writeBinding } from "../../../src/state/store.js";
import { EMAIL_NOT_NOW, EMAIL_QUESTION, NOT_CONNECTED_NUDGE, sessionLine } from "../../../src/words/state.js";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-04T10:00:00.000Z");

interface World {
  dir: string;
  paths: Paths;
  cwd: string;
  /** The stub build folder: its `cli.js` notes each connect start, its `drain.js` does nothing. */
  helperJs: string;
  starts(): number;
}

function world(connected: boolean): World {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-nudge-")));
  const paths = pathsFor(join(dir, "worklog"));
  const build = join(dir, "build");
  mkdirSync(build);
  const log = join(dir, "starts.log");
  writeFileSync(join(build, "cli.js"), `require("node:fs").appendFileSync(${JSON.stringify(log)}, "x\\n");`);
  writeFileSync(join(build, "drain.js"), "");
  writeFileSync(join(build, "package.json"), '{"type":"commonjs"}');
  const cwd = join(dir, "sample-shop");
  mkdirSync(cwd);
  execFileSync("git", ["init", "-q", cwd], { env: { PATH: process.env["PATH"] ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" } });
  if (connected) {
    mkdirSync(paths.root, { recursive: true });
    writeFileSync(paths.vaultFile, "{}"); // the hook only looks whether it is there
    writeFileSync(join(paths.root, "running"), ""); // as connect leaves it
    writeBinding(paths, { installId: "install-1", accountId: "account-a", consent: true, consentVersion: "v1" });
    const box = Box.open(paths)!;
    markChoiceSent(box, setChoice(box, projectOf(cwd)!, true, T0 - DAY));
  }
  return { dir, paths, cwd, helperJs: join(build, "drain.js"), starts: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0) };
}

const ev = (name: string, cwd: string, sid = "chat-1", more: object = {}): Record<string, unknown> => ({ hook_event_name: name, session_id: sid, cwd, ...more });

/** Through the hook's own entry, as Claude Code calls it. `canAsk`: a person sits at the chat; `canOpen`: a browser can open. */
function start(w: World, o: { canAsk?: boolean; canOpen?: boolean; sid?: string; more?: object } = {}): Record<string, unknown> | undefined {
  const out = handle(JSON.stringify(ev("SessionStart", w.cwd, o.sid ?? "chat-1", o.more ?? {})), w.paths, w.helperJs, undefined, o.canOpen ?? false, "/nowhere", o.canAsk ?? true);
  return out === undefined ? undefined : (JSON.parse(out) as Record<string, unknown>);
}

const said = (o: Record<string, unknown> | undefined): string | undefined => o?.["systemMessage"] as string | undefined;
const context = (o: ReturnType<typeof onAsk>): string | undefined => o?.hookSpecificOutput?.additionalContext;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 700));

function status(w: World, s: { mark: number | null | "none"; insights?: number; pastDone?: number; emailWanted?: number }): void {
  mkdirSync(w.paths.helperDir, { recursive: true });
  const projects = Array.from({ length: s.emailWanted ?? 0 }, (_, i) => ({ project_ref: String(i).repeat(64).slice(0, 64), email_wanted: true }));
  writeFileSync(statusFile(w.paths.helperDir), JSON.stringify({ state: "working", ...(s.mark === "none" ? {} : { session_mark: s.mark }), insights_since_session: s.insights ?? 0, past_done_since_session: s.pastDone ?? 0, projects }));
}

function withInternal<T>(f: () => T): T {
  const was = process.env["ONEPEEK_WORKLOG_INTERNAL"];
  process.env["ONEPEEK_WORKLOG_INTERNAL"] = "1";
  try {
    return f();
  } finally {
    if (was === undefined) delete process.env["ONEPEEK_WORKLOG_INTERNAL"];
    else process.env["ONEPEEK_WORKLOG_INTERNAL"] = was;
  }
}

// ---- session start, connected ----

test("session line (J24): shown once when the status counts were made from the current session mark; then the mark moves on", () => {
  const w = world(true);
  status(w, { mark: null, insights: 6, pastDone: 2, emailWanted: 1 });
  const line = sessionLine({ insights: 6, pastDone: 2, emailWaiting: 1 })!;
  assert.equal(line, "OnePeek Owl: 6 insights saved since your last session; past work done for 2 projects; waiting for your git email in 1 project.");
  assert.equal(said(start(w)), line);
  const mark = sessionMark(w.paths.root);
  assert.ok(mark !== undefined, "the mark moved on");
  assert.equal(said(start(w, { sid: "chat-2" })), undefined, "the same counts were made from the old mark: not said again");
  status(w, { mark, insights: 1 });
  assert.equal(said(start(w, { sid: "chat-3" })), "OnePeek Owl: 1 insight saved since your last session.", "counts the helper made from the new mark");
});

test("session line: none when nothing changed, when the status has no mark or another one, and before sign-in", () => {
  const w = world(true);
  status(w, { mark: null });
  assert.equal(said(start(w)), undefined, "nothing changed");
  const mark = sessionMark(w.paths.root)!;
  status(w, { mark: "none", insights: 3 });
  assert.equal(said(start(w, { sid: "chat-2" })), undefined, "an older helper's status: no mark");
  status(w, { mark: mark - 1, insights: 3 });
  assert.equal(said(start(w, { sid: "chat-3" })), undefined, "counts from another mark");
});

test("session line: never headless, in Owl's own run or in plan mode, and the mark stays", () => {
  const w = world(true);
  status(w, { mark: null, insights: 4 });
  assert.equal(said(start(w, { canAsk: false })), undefined, "headless (-p)");
  assert.equal(said(start(w, { more: { permission_mode: "plan" } })), undefined, "plan mode");
  assert.equal(withInternal(() => start(w)), undefined, "Owl's own run");
  assert.equal(sessionMark(w.paths.root), undefined, "none of them moved the mark");
  assert.equal(said(start(w)), "OnePeek Owl: 4 insights saved since your last session.");
});

// ---- session start, not connected ----

test("not connected (J23, decision 1055): the line once per server day, also when no browser can open; only a display starts connect", async () => {
  const w = world(false);
  assert.equal(said(start(w, { canOpen: false })), NOT_CONNECTED_NUDGE, "no display: the line still shows");
  assert.equal(existsSync(w.paths.askedFile), false, "no browser start, so the once-per-install start stays for a prompt with a display");
  assert.equal(start(w, { canOpen: true, sid: "chat-2" }), undefined, "once per server day: no second line and no page");
  assert.equal(handle(JSON.stringify(ev("UserPromptSubmit", w.cwd, "chat-2")), w.paths, w.helperJs, undefined, true, "/nowhere", true), undefined, "nor at a prompt the same day");
  await settle();
  assert.equal(w.starts(), 0);
  noteServerClock(w.paths, Date.now() + DAY, Date.now()); // the next server day
  assert.equal(said(start(w, { canOpen: true, sid: "chat-3" })), NOT_CONNECTED_NUDGE);
  await settle();
  assert.equal(w.starts(), 1, "with a display the browser start goes with the line");
  assert.ok(existsSync(w.paths.askedFile));
  assert.equal(readdirSync(w.paths.root).filter((n) => n.startsWith("connect-nudge.")).length, 1, "older days' marks go");
});

test("not connected: the line never headless, in Owl's own run or in plan mode", async () => {
  const w = world(false);
  assert.equal(start(w, { canAsk: false, canOpen: true }), undefined, "headless");
  assert.equal(start(w, { canOpen: true, more: { permission_mode: "plan" } }), undefined, "plan mode");
  assert.equal(withInternal(() => start(w, { canOpen: true })), undefined, "Owl's own run");
  await settle();
  assert.equal(w.starts(), 0);
  assert.equal(said(start(w, { canOpen: true })), NOT_CONNECTED_NUDGE, "the day's line was not used up by them");
  await settle();
  assert.equal(w.starts(), 1);
});

// ---- the git email question ----

const keyOf = (w: World): string => projectOf(w.cwd)!.key;
function waitsForEmail(w: World): void {
  mkdirSync(noEmailDir(w.paths.root), { recursive: true });
  writeFileSync(join(noEmailDir(w.paths.root), keyOf(w)), JSON.stringify({ since: "2026-12-01T00:00:00.000Z", label: "sample-shop" }));
}
const prompt = (w: World, now: number, sid = "chat-1", more: object = {}): string | undefined => context(onAsk(ev("UserPromptSubmit", w.cwd, sid, more), w.paths, true, now));
const startAsk = (w: World, now: number, sid = "chat-1"): string | undefined => context(onAsk(ev("SessionStart", w.cwd, sid), w.paths, true, now));
const addresses = (text: string | undefined): string[] => /<addresses>\n([\s\S]*?)\n?<\/addresses>/.exec(text ?? "")?.[1]?.split("\n").filter(Boolean).map((l) => l.replace(/^- /, "")) ?? [];
const answer = (w: World, said: string, now: number): ReturnType<typeof onAsk> => {
  const q = { header: HEADER, question: EMAIL_QUESTION, multiSelect: false, options: [{ label: "a@example.test", description: "" }, { label: EMAIL_NOT_NOW, description: "" }] };
  return onAsk(ev("PostToolUse", w.cwd, "chat-1", { tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] }, tool_response: { questions: [q], answers: { [EMAIL_QUESTION]: said } } }), w.paths, true, now);
};

test("email: asked at the first prompt with this Mac's defaults and Not now; once per server day per project", () => {
  const w = world(true);
  assert.equal(prompt(w, T0), undefined, "no project waits: nothing");
  waitsForEmail(w);
  const text = prompt(w, T0 + 1000);
  assert.ok(text?.includes(EMAIL_QUESTION) && text.includes(`"${EMAIL_NOT_NOW}"`) && text.includes(`header "${HEADER}"`), text);
  assert.deepEqual(addresses(text), macAddresses().slice(0, 3), "this Mac's default author addresses");
  assert.ok(addresses(text).length >= 1);
  assert.equal(prompt(w, T0 + 2000, "chat-2"), undefined, "another chat, the same day: not again");
  assert.equal(startAsk(w, T0 + 3000, "chat-3"), undefined);
  assert.ok(prompt(w, T0 + DAY, "chat-4")?.includes(EMAIL_QUESTION), "the next server day: asked again");
});

test("email: at session start only when today's offer is ready; GitHub addresses first, at most 3, then Not now", () => {
  const w = world(true);
  waitsForEmail(w);
  assert.equal(startAsk(w, T0), undefined, "no offer yet: the first prompt asks instead");
  const box = Box.open(w.paths)!;
  saveEmailOffer(box, { date: "2026-12-03", github: "connected", emails: ["1+sample@users.noreply.github.com"] });
  assert.equal(startAsk(w, T0 + 1000, "chat-2"), undefined, "yesterday's offer is not ready");
  saveEmailOffer(box, { date: "2026-12-04", github: "connected", emails: ["1+sample@users.noreply.github.com", "sample@example.test"] });
  const text = startAsk(w, T0 + 2000, "chat-3");
  const got = addresses(text);
  assert.deepEqual(got.slice(0, 2), ["1+sample@users.noreply.github.com", "sample@example.test"], "GitHub's first");
  assert.equal(got.length, Math.min(3, 2 + macAddresses().length), "up to 3 addresses");
  assert.deepEqual(got.slice(2), macAddresses().slice(0, 1), "then this Mac's default");
  assert.equal(prompt(w, T0 + 3000, "chat-3"), undefined, "the day's ask is used");
});

test("email: Not now skips the rest of that server day; the next day asks again", () => {
  const w = world(true);
  waitsForEmail(w);
  const late = Date.parse("2026-12-04T23:59:00.000Z");
  assert.ok(prompt(w, late)?.includes(EMAIL_QUESTION), "asked late on the 4th");
  assert.equal(answer(w, EMAIL_NOT_NOW, late + 2 * 60_000), undefined, "answered Not now just after midnight");
  assert.deepEqual(JSON.parse(readFileSync(join(emailNotNowDir(w.paths.root), keyOf(w)), "utf8")), { date: "2026-12-05" });
  assert.equal(prompt(w, late + 3 * 60_000, "chat-2"), undefined, "a Not-now day: not asked although the 5th's ask is free");
  assert.ok(prompt(w, late + DAY + 2 * 60_000, "chat-3")?.includes(EMAIL_QUESTION), "the 6th: asked again");
});

test("email: never in plan mode, and plan mode does not use up the day's ask", () => {
  const w = world(true);
  waitsForEmail(w);
  assert.equal(prompt(w, T0, "chat-1", { permission_mode: "plan" }), undefined);
  assert.ok(prompt(w, T0 + 1000, "chat-2")?.includes(EMAIL_QUESTION));
});

test("email: an address (picked or typed) leaves a flag only and wakes the helper; no address is kept; no more asks", () => {
  const w = world(true);
  waitsForEmail(w);
  assert.ok(prompt(w, T0)?.includes(EMAIL_QUESTION));
  assert.equal(answer(w, "not an address", T0 + 1000), undefined, "neither an address nor Not now: nothing");
  assert.deepEqual(answer(w, "typed.other@example.test", T0 + 2000), { helper: true });
  assert.deepEqual(JSON.parse(readFileSync(join(emailSetDir(w.paths.root), keyOf(w)), "utf8")), {});
  const files = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? files(join(d, n)) : [join(d, n)]));
  for (const f of files(w.paths.root)) assert.ok(!readFileSync(f).includes("typed.other@example.test"), f);
  assert.equal(prompt(w, T0 + DAY, "chat-2"), undefined, "answered: the helper takes it from here");
});

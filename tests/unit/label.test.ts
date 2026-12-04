// The project label (LLD 4c "Project label"; decisions 700, 704, 721): the rules, the default, the follow-up name box,
// the rename, and the /onepeek-owl:status report lines. Sample folders and codes only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { onAsk } from "../../src/hook/ask.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import { choiceOf, renameChoice, setChoice, shownLabel } from "../../src/project/choices.js";
import { projectOf } from "../../src/project/key.js";
import { checkLabel, defaultLabel, labelKept, LABEL_MAX } from "../../src/project/label.js";
import { LINE_OTHER_NAME, NAME_QUESTION, nameQuestion, projectQuestion, YES_OTHER_NAME, type BoxQuestion } from "../../src/project/question.js";
import { reportLines, type JobView } from "../../src/status/jobs.js";
import { Box, writeBinding, type Binding } from "../../src/state/store.js";
import { includedLine } from "../../src/words/state.js";

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const WHO: Binding = { installId: "install-1", accountId: "account-a", consent: true, consentVersion: "v1" };

interface World {
  dir: string;
  paths: Paths;
  box: Box;
}

function world(): World {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-label-")));
  const paths = pathsFor(join(dir, "worklog"));
  mkdirSync(paths.root, { recursive: true });
  writeFileSync(paths.vaultFile, "{}");
  writeFileSync(join(paths.root, "running"), "");
  writeBinding(paths, WHO);
  return { dir, paths, box: Box.open(paths)! };
}

function repo(path: string): string {
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]): void => void execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.test", "-c", "init.defaultBranch=trunk", ...args], { cwd: path, stdio: "ignore", env: { PATH: process.env["PATH"] ?? "", HOME: path, GIT_CONFIG_NOSYSTEM: "1" } });
  git("init");
  git("commit", "--allow-empty", "-m", "sample");
  return path;
}

const ev = (name: string, cwd: string, more: object = {}): Record<string, unknown> => ({ hook_event_name: name, session_id: "chat-1", cwd, ...more });
const boxEv = (name: string, cwd: string, q: BoxQuestion, answer?: unknown, call = "call-1"): Record<string, unknown> =>
  ev(name, cwd, { tool_name: "AskUserQuestion", tool_use_id: call, tool_input: { questions: [q] }, ...(answer === undefined ? {} : { tool_response: { questions: [q], answers: { [q.question]: answer } } }) });

// ---- the rules

test("label rules: 1 to 60 characters after trimming, no control characters, no / \\ or ://, not only dots", () => {
  assert.equal(checkLabel("  sample shop  "), "sample shop");
  assert.equal(checkLabel("x".repeat(LABEL_MAX)), "x".repeat(LABEL_MAX));
  assert.equal(checkLabel("é".repeat(LABEL_MAX)), "é".repeat(LABEL_MAX), "counted in characters, not bytes");
  assert.equal(checkLabel("v1.2 tools"), "v1.2 tools");
  assert.equal(checkLabel(".hidden"), ".hidden");
  for (const bad of ["", "   ", "x".repeat(LABEL_MAX + 1), "a\tb", "a\nb", "a\u0000b", "a\u007fb", "a/b", "a\\b", "http://x", "...", ".", 7, undefined, null]) {
    assert.equal(checkLabel(bad), undefined, JSON.stringify(bad));
  }
});

test("default label: the folder name trimmed to 60; a name that fails the rules gives Project <n>", () => {
  assert.equal(defaultLabel("sample-shop", 0), "sample-shop");
  assert.equal(defaultLabel("y".repeat(80), 0), "y".repeat(LABEL_MAX));
  assert.equal(defaultLabel("...", 2), "Project 3");
  let counted = 0;
  assert.equal(defaultLabel("sample-shop", () => ++counted), "sample-shop");
  assert.equal(counted, 0, "the included projects are counted only when needed");
  assert.equal(defaultLabel("..", () => 4), "Project 5");
});

// ---- the name box

function yesOther(w: World): { cwd: string; ctx: string | undefined } {
  const cwd = repo(join(w.dir, "sample-shop"));
  onAsk(ev("SessionStart", cwd), w.paths, true, T0);
  const q = projectQuestion(projectOf(cwd)!);
  assert.deepEqual(q.options.map((o) => o.label), ["Yes", YES_OTHER_NAME, "No"]);
  onAsk(boxEv("PreToolUse", cwd, q), w.paths, true, T0);
  const out = onAsk(boxEv("PostToolUse", cwd, q, YES_OTHER_NAME), w.paths, true, T0);
  return { cwd, ctx: out?.hookSpecificOutput?.additionalContext };
}

const nameBox = (): BoxQuestion => nameQuestion("sample-shop", "Project 1")!;

test("Yes, with another name: included under the default, then the name box with the folder name and Project <n>", () => {
  const w = world();
  const { cwd, ctx } = yesOther(w);
  const c = choiceOf(w.box, projectOf(cwd)!.key)!;
  assert.deepEqual([c.included, c.label], [true, "sample-shop"]);
  const q = nameBox();
  assert.equal(q.question, NAME_QUESTION);
  assert.deepEqual(q.options.map((o) => o.label), ["sample-shop", "Project 1"]);
  assert.ok(ctx?.includes(JSON.stringify({ questions: [q] })), "the note carries the exact box");
});

const answers: [string, unknown, string, boolean][] = [
  ["the folder name", "sample-shop", "sample-shop", false],
  ["the neutral name", "Project 1", "Project 1", false],
  ["a typed name", "  Sample tools  ", "Sample tools", false],
  ["a typed name that fails the rules", "a/b", "sample-shop", true],
  ["a typed name that is too long", "z".repeat(61), "sample-shop", true],
];
for (const [what, said, label, line] of answers) {
  test(`name box: ${what}`, () => {
    const w = world();
    const { cwd } = yesOther(w);
    const q = nameBox();
    onAsk(boxEv("PreToolUse", cwd, q, undefined, "call-2"), w.paths, true, T0 + 1);
    const out = onAsk(boxEv("PostToolUse", cwd, q, said, "call-2"), w.paths, true, T0 + 1);
    const c = choiceOf(w.box, projectOf(cwd)!.key)!;
    assert.deepEqual([c.included, c.label], [true, label]);
    assert.equal(out?.systemMessage, line ? labelKept("sample-shop") : includedLine(label)); // D4: the included line names the chosen label
    // the answer is used once
    onAsk(boxEv("PostToolUse", cwd, q, "Project 1", "call-2"), w.paths, true, T0 + 2);
    assert.equal(choiceOf(w.box, projectOf(cwd)!.key)!.label, label);
  });
}

test("name box: dismissed, forged or changed keeps the default", () => {
  const cases: [string, (cwd: string, q: BoxQuestion) => Record<string, unknown>[]][] = [
    ["dismissed", (c, q) => [boxEv("PreToolUse", c, q, undefined, "call-2"), { ...boxEv("PostToolUse", c, q, undefined, "call-2"), tool_response: {} }]],
    ["no box was shown", (c, q) => [boxEv("PostToolUse", c, q, "Project 1", "call-2")]],
    ["another call", (c, q) => [boxEv("PreToolUse", c, q, undefined, "call-2"), boxEv("PostToolUse", c, q, "Project 1", "call-3")]],
    ["changed options", (c, q) => {
      const x = { ...q, options: [q.options[0]!, { label: "Secret name", description: q.options[1]!.description }] };
      return [boxEv("PreToolUse", c, x, undefined, "call-2"), boxEv("PostToolUse", c, x, "Secret name", "call-2")];
    }],
  ];
  for (const [name, make] of cases) {
    const w = world();
    const { cwd } = yesOther(w);
    for (const e of make(cwd, nameBox())) onAsk(e, w.paths, true, T0 + 1);
    assert.equal(choiceOf(w.box, projectOf(cwd)!.key)!.label, "sample-shop", name);
  }
});

test("name box: the plain Yes opens no name box; two equal names give the line instead of a box", () => {
  const w = world();
  const cwd = repo(join(w.dir, "sample-shop"));
  onAsk(ev("SessionStart", cwd), w.paths, true, T0);
  const q = projectQuestion(projectOf(cwd)!);
  onAsk(boxEv("PreToolUse", cwd, q), w.paths, true, T0);
  assert.deepEqual(onAsk(boxEv("PostToolUse", cwd, q, "Yes"), w.paths, true, T0), { systemMessage: includedLine("sample-shop"), helper: true }); // no box, the D4 included line
  assert.equal(nameQuestion("Project 2", "Project 2"), undefined);
  assert.match(LINE_OTHER_NAME("Project 2"), /\/onepeek-owl:projects/);
});

// ---- rename

test("rename: only an included project, only a name that passes the rules, trimmed and marked for the heartbeat", () => {
  const w = world();
  const p = projectOf(repo(join(w.dir, "sample-shop")))!;
  assert.equal(renameChoice(w.box, p.key, "Sample tools", T0), false, "no choice yet");
  setChoice(w.box, p, false, T0);
  assert.equal(renameChoice(w.box, p.key, "Sample tools", T0), false, "not included");
  setChoice(w.box, p, true, T0);
  assert.equal(shownLabel(choiceOf(w.box, p.key)!), "sample-shop");
  for (const bad of ["", "a/b", "...", "a\nb"]) assert.equal(renameChoice(w.box, p.key, bad, T0 + 1), false, bad);
  assert.equal(renameChoice(w.box, p.key, "  Sample tools ", T0 + 2), true);
  const c = choiceOf(w.box, p.key)!;
  assert.deepEqual([c.label, c.label_set_at, shownLabel(c)], ["Sample tools", T0 + 2, "Sample tools"]);
  setChoice(w.box, p, true, T0 + 3);
  assert.equal(choiceOf(w.box, p.key)!.label, "Sample tools", "a later choice keeps the name");
});

// ---- /onepeek-owl:status lines

const job = (o: Partial<JobView>): JobView => ({ kind: "daily", project_ref: "ref-1", window: { from: "2026-11-19", to: "2026-11-19" }, state: "due", ...o });

test("/onepeek-owl:status: due, gave up and not sent, each with its reason, newest first, labels by ref", () => {
  const label = (ref: string): string => (ref === "ref-1" ? "sample-shop" : "a project");
  const lines = reportLines(
    [
      job({}),
      job({ kind: "hourly", state: "queued", window: { from: "2026-11-20", to: "2026-11-20" }, last_error: "server_down" }),
      job({ kind: "past", state: "gave_up", reason: "attempts_exhausted", window: { from: "2026-11-01", to: "2026-11-07" } }),
      job({ state: "gave_up", reason: "update_needed", project_ref: "ref-9" }),
      job({ state: "gave_up", reason: "server_refused", last_error: "invalid_record" }),
      job({ state: "acked" }),
      job({ state: "dropped" }),
    ],
    label,
  );
  assert.deepEqual(lines, [
    "Reports due: 2.",
    "  hourly report for sample-shop (2026-11-20): waiting to send (last try: server_down).",
    "  daily report for sample-shop (2026-11-19): not written yet.",
    "Reports Owl gave up on: 2.",
    "  daily report for a project (2026-11-19): gave up: Claude Code needs an update.",
    "  past report for sample-shop (2026-11-01 to 2026-11-07): gave up: tried 3 times without an answer.",
    "Reports not sent: 1.",
    "  daily report for sample-shop (2026-11-19): not sent: invalid_record.",
  ]);
  assert.deepEqual(reportLines([job({ state: "acked" })], label), [], "nothing to say when all are acked");
  assert.equal(reportLines(Array.from({ length: 15 }, () => job({})), label, 10).length, 11, "at most 10 lines of a kind");
});

// The run guard (LLD 4e) and decision 1037 (every allowed git call carries --no-textconv).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, expandBraces, run } from "../../../src/run/guard.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "owl-guard-")));
const root = join(base, "proj");
const chats = join(base, "cfg", "projects", "-proj");
const other = join(base, "cfg", "projects", "-other");
for (const d of [join(root, "src"), chats, other]) mkdirSync(d, { recursive: true });
writeFileSync(join(root, "src", "a.ts"), "x");
writeFileSync(join(base, "secret"), "k");
symlinkSync(join(base, "secret"), join(root, "link"));
const S = { root, chats };
const bash = (command: string) => decide(JSON.stringify({ tool_name: "Bash", tool_input: { command } }), S);
const tool = (tool_name: string, tool_input: Record<string, unknown>) => decide(JSON.stringify({ tool_name, tool_input }), S);

test("guard denies every write, run and escape form of git", () => {
  for (const c of [
    "git log --output=/Users/x/.zshrc", "git log --output /tmp/f", "git show --output=/tmp/f", "git -c core.pager=sh log", "git --config-env=a=b log",
    "git diff --ext-diff", "git log --textconv", `git diff --no-index ${join(base, "secret")} x`, "git --exec-path=/tmp log",
    "git -C / log", "git --git-dir=/tmp log", "git --work-tree=/tmp diff", "git log -- ../secret", `git log -- ${join(base, "secret")}`, "git log -- link",
    "git config user.email", "git push", "git log; id", "git log | sh", "git log $(id)", "git log `id`", "git log > f", "git log\nid", "git log --foo",
    "git log ~/x", "git log --author=~/x", "git log *", "git log -n x", "git blame -L :fn a", "git log -P", "git log --paginate", "git diff ../x ../y",
    "git log 'unclosed", "ls", "", "git", "git diff =ssh =ls", "git log =ls", "git show HEAD:../secret", "git show HEAD:../../x", "git diff HEAD:..",
  ]) assert.equal(bash(c).allow, false, c);
});

test("a quoted word starting with = is re-emitted quoted, never as zsh's =cmd", () => {
  for (const [c, want] of [
    ['git diff "=ssh" "=ls"', "git diff --no-textconv --no-ext-diff '=ssh' '=ls'"],
    ["git log '=ls'", "git log --no-textconv --no-ext-diff '=ls'"],
    ['git log "--author==x"', "git log --no-textconv --no-ext-diff --author==x"],
  ] as const) assert.deepEqual(bash(c), { allow: true, command: want }, c);
  for (const c of ['git diff "=ssh" "=ls"', "git log '=ls'", 'git show -- "=ls"']) {
    const v = bash(c);
    if (v.allow) assert.ok(!/ =/.test(v.command ?? ""), c);
  }
});

test("guard allows the read forms and forces --no-textconv and --no-ext-diff (decision 1037)", () => {
  for (const [c, want] of [
    ["git log --format=%aI --author=a@b.c -n 50", "git log --no-textconv --no-ext-diff --format=%aI --author=a@b.c -n 50"],
    ["git show --stat abc123", "git show --no-textconv --no-ext-diff --stat abc123"],
    ["git blame -L 1,20 -- src/a.ts", "git blame --no-textconv --no-ext-diff -L 1,20 -- src/a.ts"],
    ["git diff --stat HEAD~3 HEAD", "git diff --no-textconv --no-ext-diff --stat 'HEAD~3' HEAD"],
    ['git log -p "--format=%h %s"', "git log --no-textconv --no-ext-diff -p '--format=%h %s'"],
  ] as const) assert.deepEqual(bash(c), { allow: true, command: want }, c);
  const out = JSON.parse(run([root, chats], JSON.stringify({ tool_name: "Bash", tool_input: { command: "git log -n 5", description: "d" } })));
  assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
  assert.equal(out.hookSpecificOutput.updatedInput.command, "git log --no-textconv --no-ext-diff -n 5");
  assert.equal(out.hookSpecificOutput.updatedInput.description, "d");
});

test("guard keeps Read, Grep and Glob inside the project and its own chats", () => {
  assert.equal(tool("Read", { file_path: join(root, "src", "a.ts") }).allow, true);
  assert.equal(tool("Read", { file_path: join(chats, "s.jsonl") }).allow, true);
  assert.equal(tool("Grep", { pattern: "x", path: root }).allow, true);
  assert.equal(tool("Glob", { pattern: "src/**/*.ts" }).allow, true);
  for (const [t, i] of [
    ["Read", { file_path: join(base, "home", ".ssh", "id_ed25519") }], ["Read", { file_path: join(base, "home", ".aws", "credentials") }],
    ["Read", { file_path: join(base, "home", ".gitconfig") }], ["Read", { file_path: "../secret" }], ["Read", { file_path: join(root, "link") }],
    ["Read", { file_path: join(other, "s.jsonl") }], ["Grep", { pattern: "x", path: base }], ["Grep", { pattern: "x", glob: "../**" }],
    ["Glob", { pattern: "../*" }], ["Glob", { pattern: `${base}/*` }], ["Read", {}], ["WebFetch", { url: "x" }],
    ["Glob", { pattern: "{/etc,src}/*" }], ["Glob", { pattern: `{${base},src}/*` }], ["Glob", { pattern: "{.,}./*" }], ["Glob", { pattern: "{~,src}/*" }],
    ["Glob", { pattern: "{a,{/etc,b}}/*" }], ["Glob", { pattern: "{src,x" }], ["Glob", { pattern: "src}/*" }], ["Glob", { pattern: "\\{/etc,src}/*" }],
    ["Grep", { pattern: "x", glob: "{/etc,src}/*" }], ["Grep", { pattern: "x", glob: "{.,}./*" }], ["Grep", { pattern: "x", glob: "{~,a}/*" }],
    ["Grep", { pattern: "x", path: "{/etc,src}" }], ["Glob", { pattern: "*", path: "{/etc,src}" }],
  ] as const) assert.equal(tool(t, i).allow, false, JSON.stringify(i));
  for (const [t, i] of [["Glob", { pattern: "src/**/*.{ts,tsx}" }], ["Grep", { pattern: "x", glob: "*.{ts,js}" }]] as const) assert.equal(tool(t, i).allow, true, JSON.stringify(i));
  assert.deepEqual(expandBraces("a{b,{c,d}}e"), ["abe", "ace", "ade"]);
  assert.equal(expandBraces("{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}"), undefined, "too many patterns");
});

test("guard fails closed on bad input or no scope", () => {
  assert.equal(decide("not json", S).allow, false);
  assert.equal(decide(JSON.stringify({ tool_name: "Bash" }), S).allow, false);
  assert.equal(decide(JSON.stringify({ tool_name: "Read", tool_input: { file_path: join(root, "src", "a.ts") } }), { root: "", chats: "" }).allow, false);
  assert.equal(JSON.parse(run([], "{")).hookSpecificOutput.permissionDecision, "deny");
});

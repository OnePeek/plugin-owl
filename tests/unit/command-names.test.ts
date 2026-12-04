// Command names (LLD 4d "Commands", D1): Claude Code runs a plug-in skill only as `/onepeek-owl:<verb>`, so every text Owl
// ships names that form and only verbs that have a skill folder. No old `/onepeek-<word>` form is left anywhere it ships.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { cmd, VERBS } from "../../src/words/commands.js";
import { repoRoot } from "../helpers/paths.js";

const ROOT = repoRoot();
const TEXT = /\.(ts|md|json|mjs)$/;
const walk = (p: string): string[] => (!existsSync(p) ? [] : statSync(p).isDirectory() ? readdirSync(p).flatMap((n) => walk(join(p, n))) : TEXT.test(p) ? [p] : []);
const shipped = (): string[] => [join(ROOT, "src"), join(ROOT, "skills"), join(ROOT, "docs"), join(ROOT, "hooks"), join(ROOT, "README.md")].flatMap(walk);

test("every skill folder is a verb, has a SKILL.md, takes no frontmatter name and only the person starts it", () => {
  const folders = readdirSync(join(ROOT, "skills")).sort();
  assert.deepEqual(folders, [...VERBS].sort());
  for (const v of folders) {
    const md = readFileSync(join(ROOT, "skills", v, "SKILL.md"), "utf8");
    const front = md.split("---")[1] ?? "";
    assert.ok(!/^name:/m.test(front), `${v}: no frontmatter name`);
    assert.match(front, /^disable-model-invocation: true$/m, v);
  }
});

test("no old /onepeek-<word> form in src, skills, hooks, README or docs", () => {
  const bad: string[] = [];
  for (const f of shipped()) {
    readFileSync(f, "utf8").split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/(?<![\w.])\/onepeek-(?!owl:)[a-z]/g)) bad.push(`${relative(ROOT, f)}:${i + 1}: ${line.slice(Math.max(0, m.index - 20), m.index + 30).trim()}`);
    });
  }
  assert.deepEqual(bad, []);
});

test("every /onepeek-owl:<verb> named has its skill folder", () => {
  const bad: string[] = [];
  for (const f of shipped()) {
    for (const m of readFileSync(f, "utf8").matchAll(/\/onepeek-owl:([a-z][a-z-]*)/g)) {
      if (!existsSync(join(ROOT, "skills", m[1]!, "SKILL.md"))) bad.push(`${relative(ROOT, f)}: /onepeek-owl:${m[1]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("cmd() gives the namespaced form for Claude Code and the CLI line for other tools", () => {
  assert.equal(cmd("connect"), "/onepeek-owl:connect");
  assert.equal(cmd("resume", { here: true }), "/onepeek-owl:resume here");
  assert.equal(cmd("pause", { here: true, tool: "codex" }), "owl pause --here --tool=codex");
  assert.equal(cmd("reset", { tool: "codex" }), "owl connect --reset --tool=codex");
});

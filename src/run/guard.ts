// The run guard (LLD section 4e): Owl's own PreToolUse hook, loaded ONLY into the hidden run through `--settings`. Every
// Bash, Read, Grep and Glob call of that run comes here first. It allows the four read-only git forms with options from a
// short list, and reads inside two folders (the project root and this project's chat folder); everything else is denied.
// Decision 1037: every allowed git call is rewritten to carry `--no-textconv` and `--no-ext-diff`, so the person's own
// textconv filters and external diff drivers never run inside the hidden run.
// It fails closed: bad input or any error answers deny. It does no I/O beyond reading its input and resolving paths. It is
// a separate script from Owl's normal hooks, so ONEPEEK_WORKLOG_INTERNAL=1 does not quiet it.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isMain } from "../entry.js";

export type Verdict = { allow: false; reason: string } | { allow: true; command?: string };

export interface GuardScope {
  /** The project root (the run's working directory). */
  root: string;
  /** This project's Claude Code chat folder. */
  chats: string;
}

const deny = (reason: string): Verdict => ({ allow: false, reason });

/** Characters that let a shell do more than run one command, or split words in more than one way. */
const SHELL = /[;|&><`$(){}\\\n\r]/;
/** Outside quotes these expand (globs, tilde, history, zsh's `=cmd`, comments): the split would not be unambiguous. */
const UNQUOTED = /[*?[\]!#^]/;

/** Splits by plain quote rules. Undefined: an open quote, or a word the shell would expand. */
export function words(command: string): string[] | undefined {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] as string;
    if (quote) {
      if (ch === quote) quote = undefined;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (has) out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    if (UNQUOTED.test(ch)) return undefined;
    // a tilde expands at the start of a word and after `=` or `:` (bash expands `--opt=~/x` too)
    if (ch === "~" && (!has || cur.endsWith("=") || cur.endsWith(":"))) return undefined;
    if (ch === "=" && !has) return undefined; // zsh: `=cmd` is the path of cmd
    cur += ch;
    has = true;
  }
  if (quote) return undefined;
  if (has) out.push(cur);
  return out;
}

/** Options that take the rest of the word (`--x=...`), flags, and options whose value is the next word (checked). */
interface OptionList {
  prefix: readonly string[];
  flags: readonly string[];
  next: Readonly<Record<string, RegExp>>;
}
const NUM = /^\d{1,6}$/;
const OPTIONS: Record<"log" | "show" | "diff" | "blame", OptionList> = {
  log: { prefix: ["--format=", "--pretty=", "--since=", "--until=", "--after=", "--before=", "--author=", "--max-count=", "--skip=", "--date="], flags: ["--oneline", "--no-merges", "--reverse", "--stat", "--shortstat", "--name-only", "--name-status", "-p", "--no-color"], next: { "-n": NUM } },
  show: { prefix: ["--format=", "--pretty="], flags: ["--stat", "--shortstat", "--name-only", "--name-status", "--oneline", "--no-color"], next: {} },
  diff: { prefix: [], flags: ["--stat", "--shortstat", "--name-only", "--name-status", "--no-color", "--cached"], next: {} },
  blame: { prefix: ["--date="], flags: ["-w"], next: { "-L": /^\d{1,7},\d{1,7}$/ } },
};
/** Always denied, whatever the list says (named so a later list change cannot let one through). */
const NEVER = ["-c", "--config-env", "--output", "--ext-diff", "--textconv", "--no-index", "--exec-path", "-C", "--git-dir", "--work-tree", "--namespace", "--paginate", "-P"];
const numeric: Record<string, RegExp> = { "--max-count=": NUM, "--skip=": NUM };

/** The real path, symlinks followed; for a path that does not exist yet, its nearest existing folder's real path. */
function real(p: string): string {
  let at = p;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch {
      const up = dirname(at);
      if (up === at) return p;
      rest.push(basename(at));
      at = up;
    }
  }
}

const inside = (p: string, dir: string): boolean => {
  const r = relative(dir, p);
  return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r));
};

/** A path (relative to the root) that resolves, symlinks followed, inside one of `dirs`. */
function within(p: string, base: string, dirs: string[]): boolean {
  if (p === "" || p.includes("\0")) return false;
  const full = real(resolve(base, p));
  return dirs.some((d) => inside(full, d));
}

/** `..` as a path step, also after `:` (a `rev:path` such as `HEAD:../x` names a tree path above the root). */
const PATH_UP = /(^|[\\/:])\.\.([\\/]|$)/;

/** A Bash command of the hidden run: the allowed form rewritten with --no-textconv and --no-ext-diff, or a deny. */
export function checkBash(command: string, s: GuardScope): Verdict {
  if (typeof command !== "string" || command.length > 4000) return deny("Only one plain read-only git command may run here.");
  if (SHELL.test(command)) return deny("No shell features: only one plain git log, show, diff or blame command may run here.");
  const w = words(command);
  if (!w || w.length < 2) return deny("Only one plain read-only git command may run here.");
  const [git, sub, ...rest] = w as [string, string, ...string[]];
  if (git !== "git" || !(sub in OPTIONS)) return deny("Only git log, git show, git diff and git blame may run here, with no option before the subcommand.");
  const list = OPTIONS[sub as keyof typeof OPTIONS];
  const root = real(s.root);
  let paths = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (paths) {
      if (!within(a, s.root, [root])) return deny("Only paths inside this project may be named.");
      continue;
    }
    if (a === "--") {
      paths = true;
      continue;
    }
    if (a.startsWith("-")) {
      if (NEVER.some((n) => a === n || a.startsWith(`${n}=`) || (n.length === 2 && a.startsWith(n)))) return deny(`The option ${a.split("=")[0]} is not allowed here.`);
      if (list.flags.includes(a)) continue;
      const pre = list.prefix.find((p) => a.startsWith(p));
      if (pre) {
        const re = numeric[pre];
        if (re && !re.test(a.slice(pre.length))) return deny(`The option ${pre.slice(0, -1)} needs a number.`);
        continue;
      }
      const re = list.next[a];
      if (re) {
        const v = rest[++i];
        if (v === undefined || !re.test(v)) return deny(`The option ${a} needs a plain value.`);
        continue;
      }
      return deny(`The option ${a.split("=")[0]} is not allowed here.`);
    }
    // a revision (or a path without `--`): never an absolute path, never out of the root, and an existing path stays inside
    if (isAbsolute(a) || PATH_UP.test(a)) return deny("Only revisions and paths inside this project may be named.");
    const full = resolve(s.root, a);
    if (existsSync(full) && !inside(real(full), root)) return deny("Only paths inside this project may be named.");
  }
  // decision 1037: the person's textconv filters and external diff drivers never run in the hidden run
  // a word starting with `=` is always quoted: zsh expands an unquoted `=cmd` to the path of cmd (outside the project)
  const q = (x: string): string => (/^[A-Za-z0-9_@%+:,./-][A-Za-z0-9_@%+=:,./-]*$/.test(x) ? x : `'${x.replace(/'/g, "")}'`);
  if (rest.some((x) => x.includes("'"))) return deny("No quotes inside a value.");
  return { allow: true, command: ["git", sub, "--no-textconv", "--no-ext-diff", ...rest.map(q)].join(" ") };
}

/** The fixed leading part of a glob pattern: up to the last separator before its first glob character. */
export function fixedPart(pattern: string): string {
  const i = pattern.search(/[*?[{]/);
  if (i < 0) return pattern;
  const cut = Math.max(pattern.lastIndexOf("/", i), pattern.lastIndexOf("\\", i));
  return cut < 0 ? "" : pattern.slice(0, cut + 1);
}

/** At most this many patterns from one brace pattern; more is denied. */
const MAX_BRACES = 64;

/**
 * Every pattern a brace pattern stands for (`{a,b}/x` is `a/x` and `b/x`), so each one is checked on its own (`{/etc,src}/*`
 * must not pass as one relative pattern). Undefined: unbalanced or escaped braces, or too many patterns.
 */
export function expandBraces(pattern: string): string[] | undefined {
  if (pattern.includes("\\") && /[{}]/.test(pattern)) return undefined;
  const open = pattern.indexOf("{");
  if (open < 0) return pattern.includes("}") ? undefined : [pattern];
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let i = open; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      close = i;
      break;
    } else if (ch === "," && depth === 1) commas.push(i);
  }
  if (close < 0 || pattern.slice(0, open).includes("}")) return undefined;
  const cuts = [open, ...commas, close];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const out: string[] = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const more = expandBraces(head + pattern.slice((cuts[k] as number) + 1, cuts[k + 1]) + tail);
    if (!more) return undefined;
    out.push(...more);
    if (out.length > MAX_BRACES) return undefined;
  }
  return out;
}

/** A Read, Grep or Glob call: allowed only inside the project root or this project's chat folder. */
export function checkRead(tool: string, input: Record<string, unknown>, s: GuardScope): Verdict {
  const dirs = [real(s.root), real(s.chats)];
  const str = (k: string): string | undefined => (typeof input[k] === "string" ? (input[k] as string) : undefined);
  const no = deny("Only files inside this project and its Claude Code chats may be read here.");
  if (tool === "Read") {
    const p = str("file_path");
    return p !== undefined && within(p, s.root, dirs) ? { allow: true } : no;
  }
  const base = str("path") ?? s.root;
  if (/[{}]/.test(base) || !within(base, s.root, dirs)) return no;
  const baseDir = resolve(s.root, base);
  if (tool === "Grep") {
    const g = str("glob");
    if (g === undefined) return { allow: true };
    const all = expandBraces(g);
    return all && all.every((x) => !isAbsolute(x) && !PATH_UP.test(x) && !x.startsWith("~")) ? { allow: true } : no;
  }
  if (tool === "Glob") {
    const pat = str("pattern");
    const all = pat === undefined ? undefined : expandBraces(pat);
    if (!all) return no;
    for (const x of all) {
      if (PATH_UP.test(x) || x.startsWith("~")) return no;
      const fixed = fixedPart(x);
      if (!within(fixed === "" ? "." : fixed, baseDir, dirs)) return no;
    }
    return { allow: true };
  }
  return deny("This tool is not allowed here.");
}

/** One hook input to one verdict. Anything that cannot be read is denied. */
export function decide(raw: string, s: GuardScope): Verdict {
  try {
    if (!s.root || !s.chats || !isAbsolute(s.root) || !isAbsolute(s.chats)) return deny("The run guard has no scope.");
    const ev = JSON.parse(raw) as { tool_name?: unknown; tool_input?: unknown };
    const input = ev.tool_input;
    if (!input || typeof input !== "object" || Array.isArray(input)) return deny("The tool call could not be read.");
    const i = input as Record<string, unknown>;
    if (ev.tool_name === "Bash") return typeof i["command"] === "string" ? checkBash(i["command"], s) : deny("The tool call could not be read.");
    if (ev.tool_name === "Read" || ev.tool_name === "Grep" || ev.tool_name === "Glob") return checkRead(ev.tool_name, i, s);
    return deny("This tool is not allowed here.");
  } catch {
    return deny("The run guard could not check this call.");
  }
}

/** The hook's answer (Claude Code PreToolUse output). An allowed Bash call carries its rewritten command. */
export function answer(v: Verdict, input?: Record<string, unknown>): string {
  const out = v.allow
    ? { hookEventName: "PreToolUse", permissionDecision: "allow", ...(v.command !== undefined ? { updatedInput: { ...(input ?? {}), command: v.command } } : {}) }
    : { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason };
  return JSON.stringify({ hookSpecificOutput: out });
}

/** `node guard.js <project root> <chat folder>`; the hook input on stdin. */
export function run(argv: string[], raw: string): string {
  const s = { root: argv[0] ?? "", chats: argv[1] ?? "" };
  const v = decide(raw, s);
  let input: Record<string, unknown> | undefined;
  try {
    input = (JSON.parse(raw) as { tool_input?: Record<string, unknown> }).tool_input;
  } catch {
    input = undefined;
  }
  return answer(v, input);
}

if (isMain(import.meta.url)) {
  let raw = "";
  try {
    raw = readFileSync(0, "utf8").slice(0, 1 << 20);
  } catch {
    raw = "";
  }
  let out: string;
  try {
    out = run(process.argv.slice(2), raw);
  } catch {
    out = answer({ allow: false, reason: "The run guard could not check this call." });
  }
  process.stdout.write(out + "\n");
  process.exitCode = 0;
}

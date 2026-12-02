// The installer (decision 196, AIP-J6, LLD section 7 `src/install/`): finds the AI coding tools on this device, writes
// OnePeek Owl's hook entries into each tool's own user-level hook file, prints every file it wrote, and on uninstall
// removes exactly the entries it wrote (kept in a small list of its own). It never touches a person's own hooks, never a
// project-level or managed hook file, and never a file it cannot read as JSON. It names no tool: the adapters do.
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { adapterFor, shippedTools } from "../adapters/index.js";
import type { HookCommand, Json } from "../adapters/hookfiles.js";
import { TOOL_NAMES, type ToolId } from "../adapters/types.js";
import { readJson, writeJsonPrivate } from "../state/store.js";

/** One file the installer wrote, with the command it registered (so uninstall removes exactly that). */
export interface Written {
  tool: ToolId;
  file: string;
  /** True when the file did not exist before: uninstall deletes it once nothing else is left in it. */
  created: boolean;
  cmd: HookCommand;
}

export interface InstallOpts {
  /** The environment the tools' home folders come from (HOME, USERPROFILE). */
  env: Readonly<Record<string, string>>;
  /** The installer's own record of what it wrote. */
  listFile: string;
  /** The hook command for one tool. */
  command: (tool: ToolId) => HookCommand;
  /** Only this tool, when given. */
  only?: ToolId;
  out: (line: string) => void;
  /** Told of a found tool whose hooks come from its own OnePeek Owl plug-in (setup still connects it). */
  viaPlugin?: (tool: ToolId) => void;
}

function readList(file: string): Written[] {
  const v = readJson<{ written?: Written[] }>(file, {});
  return Array.isArray(v.written) ? v.written : [];
}

/** The document in a hook file; undefined when the file exists but is not a JSON object (then it is left alone). */
function readDoc(file: string): Json | undefined {
  if (!existsSync(file)) return {};
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
  } catch {
    return undefined;
  }
}

/** Atomic write in the file's own folder; a symlinked hook file is written where it points. */
function writeDoc(file: string, doc: Json): void {
  const target = existsSync(file) ? realpathSync(file) : file;
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.onepeek-owl.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, target);
}

export function install(o: InstallOpts): Written[] {
  let list = readList(o.listFile);
  const done: Written[] = [];
  for (const tool of shippedTools()) {
    if (o.only !== undefined && tool !== o.only) continue;
    const a = adapterFor(tool);
    const hf = a?.hookFile;
    if (!a || !hf) {
      if (o.only === tool) o.out(`${TOOL_NAMES[tool]}: its hooks come with its own plug-in; nothing to write here.`);
      continue;
    }
    const home = a.defaultHome(o.env);
    if (!hf.installed(home)) {
      o.out(`${TOOL_NAMES[tool]}: not found on this computer, skipped.`);
      continue;
    }
    if (hf.ownPlugin?.(home)) {
      o.out(`${TOOL_NAMES[tool]}: the OnePeek Owl plug-in is enabled, so its hooks come from there; nothing was written.`);
      o.viaPlugin?.(tool);
      continue;
    }
    const file = hf.path(home);
    const existed = existsSync(file);
    const doc = readDoc(file);
    if (doc === undefined) {
      o.out(`${TOOL_NAMES[tool]}: ${file} is not a JSON object, so it was left unchanged. Fix it and run setup again.`);
      continue;
    }
    const before = list.filter((w) => w.tool === tool && w.file === file);
    const cmd = o.command(tool);
    let next = doc;
    for (const w of before) next = hf.remove(next, w.cmd); // an earlier install of ours (another path) is replaced, not doubled
    next = hf.add(next, cmd);
    writeDoc(file, next);
    // a file that did not exist before our first write counts as ours to delete once empty, also across re-runs
    const created = before.length > 0 ? before.some((x) => x.created) : !existed;
    const w: Written = { tool, file, created, cmd };
    list = [...list.filter((x) => !(x.tool === tool && x.file === file)), w];
    writeJsonPrivate(o.listFile, { written: list });
    done.push(w);
    o.out(`${TOOL_NAMES[tool]}: wrote ${file}`);
    if (hf.trustHint) o.out(`  ${hf.trustHint}`);
    if (!a.testedOnRealLogs) o.out(`  Not yet tested on real ${TOOL_NAMES[tool]} sessions: a session OnePeek Owl cannot read is sent as a held gap, with no numbers.`);
  }
  if (done.length === 0) o.out("No hook file was written.");
  return done;
}

export function uninstall(o: Omit<InstallOpts, "command" | "viaPlugin">): Written[] {
  const list = readList(o.listFile);
  const removed: Written[] = [];
  const kept: Written[] = [];
  for (const w of list) {
    const hf = adapterFor(w.tool)?.hookFile;
    if ((o.only !== undefined && w.tool !== o.only) || !hf) {
      kept.push(w);
      continue;
    }
    const doc = readDoc(w.file);
    if (doc === undefined) {
      o.out(`${TOOL_NAMES[w.tool]}: ${w.file} is not a JSON object, so it was left unchanged; remove the OnePeek Owl entries by hand.`);
      kept.push(w);
      continue;
    }
    if (existsSync(w.file)) {
      const next = hf.remove(doc, w.cmd);
      if (w.created && hf.empty(next)) rmSync(realpathSync(w.file));
      else writeDoc(w.file, next);
    }
    removed.push(w);
    o.out(`${TOOL_NAMES[w.tool]}: removed OnePeek Owl from ${w.file}`);
  }
  if (kept.length === 0) rmSync(o.listFile, { force: true });
  else writeJsonPrivate(o.listFile, { written: kept });
  if (removed.length === 0) o.out("Nothing to remove: no hook file was written by this installer.");
  return removed;
}

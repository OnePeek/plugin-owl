#!/usr/bin/env node
// `owl <command>` (package `@onepeek/owl`): `setup` plus the commands of AIP-B2 and nothing else. Argument parsing is
// deliberately tiny: a command name plus the flags `--here`, `--reset` and `--tool=<id>`. Anything else is refused, so no
// content can be typed in. The terminal asks nothing and never reads stdin: the consent answer is given on the OnePeek
// "Connect this device?" page in the browser (decision 198, AIP-C1).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../entry.js";
import { changeMode, cleanupPending, COMMANDS, connect, disconnectUnconnected, finishCleanup, finishMode, neverConnected, keyStoreMessage, notConnected, orderMode, REASONS_SHOWN, resultLine, status, uninstall, verify, type CommandName, type Leftover, type Out } from "./commands.js";
import { withLock } from "./lock.js";
import { choices } from "./choices.js";
import { migrate, wipeOldFiles } from "../state/migrate.js";
import { hasOldFiles } from "../state/old.js";
import { boundTo, dropEnded, noteEnded, ordersWait, takeConnected, type Mode } from "../state/store.js";
import { ALREADY_CONNECTED, connectedLine, notTyped, UNFINISHED } from "../words/state.js";
import { allowed, NOT_TYPED_EXIT } from "../hook/typed.js";
import { NOT_DELETED } from "./engine.js";
import { openCtx, ToolNotShipped, type Ctx } from "./ctx.js";
import { setup, setupLog, unwire } from "./setup.js";
import { adapterFor, shippedTools } from "../adapters/index.js";
import { owlBase } from "../install/home.js";
import { buildInfo } from "../config.js";
import { defaultPaths, type Paths } from "../paths.js";
import { pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import { DEFAULT_TOOL, isToolId, TOOL_NAMES, type ToolId } from "../adapters/types.js";
import { KeyStoreUnavailable } from "../keystore/os.js";

const MODES: Record<"pause" | "resume" | "on" | "off", Mode> = { pause: "paused", resume: "on", on: "on", off: "off" };
const FLAGS = new Set(["--here", "--reset"]);

/** `--tool=<id>` picks which install a command acts on (decision 196: one install per tool); only a known id is taken. */
export function parseTool(argv: string[]): ToolId | undefined | { error: string } {
  const flags = argv.filter((a) => a.startsWith("--tool="));
  if (flags.length === 0) return undefined;
  const id = flags.length === 1 ? flags[0]!.slice("--tool=".length) : "";
  return isToolId(id) ? id : { error: "Unknown tool. This tool takes no content." };
}

export function parseArgs(argv: string[]): { cmd: CommandName; here: boolean; reset: boolean } | { error: string } {
  const [name, ...all] = argv;
  const rest = all.filter((a) => !a.startsWith("--tool="));
  if (!name || !(COMMANDS as readonly string[]).includes(name)) return { error: `Usage: owl <${COMMANDS.join("|")}> [--here] [--reset] [--tool=<id>]` };
  for (const f of rest) if (!FLAGS.has(f)) return { error: `Unknown argument. This tool takes no content.` };
  const tool = parseTool(all);
  if (tool !== undefined && typeof tool === "object") return tool;
  return { cmd: name as CommandName, here: rest.includes("--here"), reset: rest.includes("--reset") };
}

function unhook(only?: ToolId): void {
  unwire({ env: pickEnv(TOOL_HOME_ENV), listFile: join(defaultPaths().root, "installed-hooks.json"), owlBase: owlBase(), ...(only ? { only } : {}), out: () => undefined });
}

/** `seen`: the person sees what this run prints (inside Claude Code or a terminal); the hook's own sign-in is not seen. */
export async function runCommand(ctx: Ctx, argv: string[], out: Out, cwd: string, o: { seen?: boolean } = {}): Promise<number> {
  const seen = o.seen ?? true;
  const a = parseArgs(argv);
  if ("error" in a) {
    out.line(a.error);
    return 2;
  }
  switch (a.cmd) {
    case "setup":
      // setup opens one context per tool itself (main runs it without this one)
      return setupExit(await runSetup(out, parseTool(argv) as ToolId | undefined, a.reset));
    case "connect": {
      if (ctx.vault().install && !a.reset) {
        out.line(ALREADY_CONNECTED);
        return 1;
      }
      const file = setupLog(ctx.paths.setupLog, ctx.now);
      // `uninstall` deletes the marker: a connect that ends after it leaves no log behind
      const log = (line: string): void => void (existsSync(ctx.paths.askedFile) && file(line));
      const r = await connect(ctx, out, { reset: a.reset, log });
      log(`${TOOL_NAMES[r.tool]}: ${r.ok ? "connected" : `not connected (${r.why ?? "unknown"})`}.`);
      try {
        if (r.ok) dropEnded(ctx.paths.root);
        else if (!seen && r.why && REASONS_SHOWN.includes(r.why)) noteEnded(ctx.paths.root, r.why); // the next message says it once (J3, J4)
        // the person reads this run's own line: the next message shows nothing more (J6)
        if (r.ok && seen) takeConnected(ctx.paths.root);
      } catch {
        // only a line is lost
      }
      out.line(r.ok ? connectedLine(r.email, boundTo(ctx.paths)?.consent === true) : r.line ?? resultLine([r]));
      return r.ok ? 0 : 1;
    }
    case "status":
      status(ctx, out);
      return 0;
    case "pause":
    case "resume":
    case "on":
    case "off":
      return (await changeMode(ctx, out, MODES[a.cmd], a.here ? cwd : undefined)) ? 0 : 1;
    case "choices":
      return (await choices(ctx, out, cwd)) ? 0 : 1;
    case "verify":
      return verify(ctx, out) ? 0 : 1;
    case "uninstall":
      if (!(await uninstall(ctx, out))) return 1;
      // this tool's hook entries go too, and the stable copy once no hook points at it
      unhook(ctx.tool);
      return 0;
  }
}

/** `setup` on this computer: the hook entry of this build, the person's own tool folders, the default paths. */
export function runSetup(out: Out, only: ToolId | undefined, reset = false): ReturnType<typeof setup> {
  const root = defaultPaths();
  return setup(out, {
    env: pickEnv(TOOL_HOME_ENV),
    listFile: join(root.root, "installed-hooks.json"),
    logFile: root.setupLog,
    node: process.execPath,
    runRoot: fileURLToPath(new URL("../../..", import.meta.url)),
    version: buildInfo().pluginVersion,
    owlBase: owlBase(),
    open: async (tool) => {
      await finishCleanup({ tool, paths: defaultPaths(tool) }, out);
      const r = await withLock(defaultPaths(tool).lockFile, async () => {
        const c = await openCtx({ tool });
        migrate(c.paths, c.spool);
        return c;
      });
      if (!r.ok) throw new Error("the helper is busy");
      return r.value;
    },
    ...(only ? { only } : {}),
    ...(reset ? { reset } : {}),
  });
}

/** 0 only when at least one tool was found and every found tool is connected. */
export function setupExit(rs: { ok: boolean }[]): number {
  return rs.length > 0 && rs.every((r) => r.ok) ? 0 : 1;
}

export interface DisconnectOpts {
  /** Opens one tool's install; throws KeyStoreUnavailable when its key cannot be read. */
  open: (tool: ToolId) => Promise<Ctx>;
  /** Where a tool's install is, and how its key is reached. */
  at: (tool: ToolId) => Leftover;
  /** Removes the hook entries of one tool, or of every tool. */
  unhook: (only?: ToolId) => void;
}

/**
 * `uninstall` (UC-PLG-005) for one tool, or with none for every tool's install on this computer and every hook entry Owl ever
 * wrote. Every install is opened before anything is changed: if one key store does not answer, nothing changes anywhere.
 */
export async function disconnect(only: ToolId | undefined, out: Out, o: DisconnectOpts): Promise<number> {
  // only tools that were set up here; the default one always, so a first disconnect also works
  const here = (t: ToolId): boolean => existsSync(o.at(t).paths.root);
  const tools = only ? [only] : shippedTools().filter((t) => t === DEFAULT_TOOL || here(t));
  const said = (tool: ToolId): Out => (only ? out : { line: (s) => out.line(`${TOOL_NAMES[tool]}: ${s}`) });
  const opened: { tool: ToolId; ctx?: Ctx; unused?: boolean }[] = [];
  for (const tool of tools) {
    try {
      opened.push((await neverConnected(o.at(tool))) ? { tool, unused: true } : (await cleanupPending(o.at(tool))) ? { tool } : { tool, ctx: await o.open(tool) });
    } catch (e) {
      if (!(e instanceof KeyStoreUnavailable)) throw e;
      said(tool).line(keyStoreMessage(e.store));
      return 1;
    }
  }
  const done: ToolId[] = [];
  for (const { tool, ctx, unused } of opened) if (unused ? await disconnectUnconnected(o.at(tool), said(tool)) : ctx ? await uninstall(ctx, said(tool)) : await finishCleanup(o.at(tool), said(tool), true)) done.push(tool);
  const all = done.length === opened.length;
  if (all && !only) o.unhook();
  else for (const tool of done) o.unhook(tool);
  if (!all && done.length > 0) {
    const names = (ts: ToolId[]): string => ts.map((t) => TOOL_NAMES[t]).join(", ");
    out.line(`Disconnected: ${names(done)}. Not disconnected: ${names(opened.map((x) => x.tool).filter((t) => !done.includes(t)))}.`);
  }
  return all ? 0 : 1;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const out: Out = { line: (s) => void process.stdout.write(s + "\n") };
  const tool = parseTool(argv);
  if (tool !== undefined && typeof tool === "object") {
    out.line(tool.error);
    process.exitCode = 2;
    return;
  }
  const a = parseArgs(argv);
  if ("error" in a) {
    out.line(a.error);
    process.exitCode = 2;
    return;
  }
  // LLD 4d (record 926): inside Claude Code, connect, reset, disconnect and projects run only after the person typed them
  const insideClaude = process.env["CLAUDECODE"] === "1";
  const gate = allowed(defaultPaths(tool ?? DEFAULT_TOOL).root, a.cmd === "setup" ? "connect" : a.cmd, a.reset, insideClaude);
  if (!gate.ok) {
    out.line(notTyped(gate.verb));
    process.exitCode = NOT_TYPED_EXIT;
    return;
  }
  if (a.cmd === "setup") {
    process.exitCode = setupExit(await runSetup(out, tool, a.reset));
    return;
  }
  if (a.cmd === "connect" && !adapterFor(tool ?? DEFAULT_TOOL)?.on) throw new ToolNotShipped(tool);
  const at = (t: ToolId): Leftover => ({ tool: t, paths: defaultPaths(t) });
  if (a.cmd === "uninstall") {
    process.exitCode = await disconnect(tool, out, { open: (t) => openCtx({ tool: t }), at, unhook });
    return;
  }
  // said before the key is opened: after a cut-off disconnect there may be none
  if (a.cmd === "status" && existsSync(at(tool ?? DEFAULT_TOOL).paths.removingFile)) {
    out.line(UNFINISHED);
    return;
  }
  if (a.cmd !== "connect" && !existsSync(at(tool ?? DEFAULT_TOOL).paths.vaultFile)) {
    // before sign-in: no key and no file; only what 0.1.0 left here goes
    const { paths } = at(tool ?? DEFAULT_TOOL);
    if (!adapterFor(tool ?? DEFAULT_TOOL)) throw new ToolNotShipped(tool);
    if (hasOldFiles(paths)) await withLock(paths.lockFile, () => wipeOldFiles(paths));
    process.exitCode = notConnected(a.cmd, paths, out);
    return;
  }
  // a disconnect that was cut off is finished first
  if (a.cmd === "connect") await finishCleanup(at(tool ?? DEFAULT_TOOL), out);
  const paths = at(tool ?? DEFAULT_TOOL).paths;
  // opened under the lock: of two first commands at once only one makes the key
  const open = (): ReturnType<typeof withLock<Ctx>> => withLock(paths.lockFile, async () => {
    const c = await openCtx(tool !== undefined ? { tool } : {});
    migrate(paths, c.spool);
    return c;
  }, 20_000);
  if (a.cmd === "pause" || a.cmd === "resume" || a.cmd === "on" || a.cmd === "off") {
    process.exitCode = await runMode(paths, out, MODES[a.cmd], a.here ? process.cwd() : undefined, open);
    return;
  }
  const r = await open();
  if (!r.ok) {
    out.line("The helper is busy; try again in a moment.");
    process.exitCode = 1;
    return;
  }
  process.exitCode = await runCommand(r.value, argv, out, process.cwd(), { seen: insideClaude || process.stdout.isTTY === true });
}

/** The order and the mode are saved first: a busy helper or a locked key store can only delay the delete. */
export async function runMode(paths: Paths, out: Out, mode: Mode, cwd: string | undefined, open: () => Promise<{ ok: true; value: Ctx } | { ok: false }>): Promise<number> {
  if (!orderMode(paths, out, mode, cwd)) return 1;
  if (mode === "on" || !ordersWait(paths)) return 0; // the helper carries an order out before it sends
  const r = await open().catch(() => ({ ok: false as const }));
  if (r.ok) return (await finishMode(r.value, out, mode)) ? 0 : 1;
  out.line(NOT_DELETED);
  return 1;
}

if (isMain(import.meta.url)) {
  main().catch((e: unknown) => {
    if (e instanceof ToolNotShipped) process.stdout.write(`This build of OnePeek Owl does not support ${isToolId(e.message) ? TOOL_NAMES[e.message] : "this tool"} yet. Nothing was changed.\n`);
    else if (e instanceof KeyStoreUnavailable) process.stdout.write(`The OS key store is unavailable (${e.store}). Nothing was changed and no new key was made: unlock the key store and run the command again.\n`);
    else process.stdout.write("Something went wrong. Nothing was changed.\n");
    process.exitCode = 1;
  });
}

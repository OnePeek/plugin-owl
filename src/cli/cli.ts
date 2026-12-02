#!/usr/bin/env node
// `owl <command>` (package `@onepeek/owl`): `setup` plus the ten commands of AIP-B2 and nothing else. Argument parsing is
// deliberately tiny: a command name plus the flags `--here`, `--reset` and `--tool=<id>`. Anything else is refused, so no
// content can be typed in. The terminal asks nothing and never reads stdin: the summaries answer is given on the OnePeek
// "Connect this device?" page in the browser (decision 198, AIP-C1).
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS, connect, discard, preview, resultLine, setMode, status, uninstall, verify, type CommandName, type Out } from "./commands.js";
import { openCtx, ToolNotShipped, type Ctx } from "./ctx.js";
import { setup, setupLog, unwire } from "./setup.js";
import { owlBase } from "../install/home.js";
import { buildInfo } from "../config.js";
import { defaultPaths } from "../paths.js";
import { pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import { isToolId, TOOL_NAMES, type ToolId } from "../adapters/types.js";
import { KeyStoreUnavailable } from "../keystore/os.js";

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

export async function runCommand(ctx: Ctx, argv: string[], out: Out, cwd: string): Promise<number> {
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
        out.line("This device is already connected. To replace its install (lost key or reinstall), run connect with --reset.");
        return 1;
      }
      const r = await connect(ctx, out, { reset: a.reset, log: setupLog(defaultPaths().setupLog, Date.now) });
      out.line(resultLine([r]));
      return r.ok ? 0 : 1;
    }
    case "status":
      status(ctx, out);
      return 0;
    case "pause":
      setMode(ctx, out, "paused", a.here ? cwd : undefined);
      return 0;
    case "resume":
    case "on":
      setMode(ctx, out, "on", a.here ? cwd : undefined);
      return 0;
    case "off":
      setMode(ctx, out, "off", a.here ? cwd : undefined);
      return 0;
    case "preview":
      preview(ctx, out);
      return 0;
    case "discard":
      await discard(ctx, out);
      return 0;
    case "verify":
      return verify(ctx, out) ? 0 : 1;
    case "uninstall":
      await uninstall(ctx, out);
      // this tool's hook entries go too, and the stable copy once no hook points at it
      unwire({ env: pickEnv(TOOL_HOME_ENV), listFile: join(defaultPaths().root, "installed-hooks.json"), owlBase: owlBase(), only: ctx.tool, out: setupLog(defaultPaths().setupLog, Date.now) });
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
    open: (tool) => openCtx({ tool }),
    ...(only ? { only } : {}),
    ...(reset ? { reset } : {}),
  });
}

/** 0 only when at least one tool was found and every found tool is connected. */
export function setupExit(rs: { ok: boolean }[]): number {
  return rs.length > 0 && rs.every((r) => r.ok) ? 0 : 1;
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
  if (!("error" in a) && a.cmd === "setup") {
    process.exitCode = setupExit(await runSetup(out, tool, a.reset));
    return;
  }
  const ctx = await openCtx(tool !== undefined ? { tool } : {});
  process.exitCode = await runCommand(ctx, argv, out, process.cwd());
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e: unknown) => {
    if (e instanceof ToolNotShipped) process.stdout.write(`This build of OnePeek Owl does not support ${isToolId(e.message) ? TOOL_NAMES[e.message] : "this tool"} yet. Nothing was changed.\n`);
    else if (e instanceof KeyStoreUnavailable) process.stdout.write(`The OS key store is unavailable (${e.store}). Nothing was changed and no new key was made: unlock the key store and run the command again.\n`);
    else process.stdout.write("Something went wrong. Nothing was changed.\n");
    process.exitCode = 1;
  });
}

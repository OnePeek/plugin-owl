// `owl setup` (decision 198, UC-PLG-001 step 1): wires every AI coding tool found on this computer (the installer, AIP-J6),
// then connects each wired tool in turn in the same run, one "Connect this device?" page per tool (decision 196). The
// terminal gets one result line; everything else (files written, per-tool notes) goes to the setup log and `status`.
import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { install } from "../install/index.js";
import type { HookCommand } from "../adapters/hookfiles.js";
import { DEFAULT_TOOL, TOOL_NAMES, type ToolId } from "../adapters/types.js";
import { connect, resultLine, shownEmail, type ConnectOpts, type ConnectResult, type Out } from "./commands.js";
import type { Ctx } from "./ctx.js";

export interface SetupOpts {
  /** The environment the tools' home folders come from (HOME, USERPROFILE, CLAUDE_CONFIG_DIR). */
  env: Readonly<Record<string, string>>;
  /** The installer's record of what it wrote. */
  listFile: string;
  /** `~/.onepeek/worklog/setup.log`. */
  logFile: string;
  /** The hook command for one tool; undefined when the install path cannot be quoted (nothing is written then). */
  command: (tool: ToolId) => HookCommand | undefined;
  /** Opens one tool's install context (its own key, vault and spool). */
  open: (tool: ToolId) => Promise<Ctx>;
  /** Only this tool, when given. */
  only?: ToolId;
  /** Test seams for each connect (browser, port, timeouts). */
  connectOpts?: (tool: ToolId) => Omit<ConnectOpts, "next" | "reset">;
  now?: () => number;
}

export async function setup(out: Out, o: SetupOpts): Promise<ConnectResult[]> {
  const log = setupLog(o.logFile, o.now ?? Date.now);
  log("setup started");
  const wired: ToolId[] = [];
  const probe = o.command(DEFAULT_TOOL); // the install path is the same for every tool
  if (probe === undefined) {
    out.line("The install path holds a quote or line break, which a hook command cannot carry. Nothing was changed.");
    return [];
  }
  const written = install({
    env: o.env,
    listFile: o.listFile,
    command: (tool) => o.command(tool) as HookCommand,
    out: log,
    viaPlugin: (tool) => void wired.push(tool),
    ...(o.only ? { only: o.only } : {}),
  });
  for (const w of written) if (!wired.includes(w.tool)) wired.push(w.tool);
  const results: ConnectResult[] = [];
  for (let i = 0; i < wired.length; i++) {
    const tool = wired[i] as ToolId;
    const next = wired[i + 1];
    const ctx = await o.open(tool);
    const v = ctx.vault();
    if (v.install) {
      // already connected on an earlier run: logging is on, no page is opened again
      log(`${TOOL_NAMES[tool]}: already connected (install ${v.install.install_id}).`);
      const email = shownEmail(v.account_email);
      results.push({ ok: true, tool, ...(email ? { email } : {}) });
      continue;
    }
    const r = await connect(ctx, out, { ...(o.connectOpts?.(tool) ?? {}), ...(next ? { next } : {}) });
    log(`${TOOL_NAMES[tool]}: ${r.ok ? "connected" : `not connected (${r.why ?? "unknown"})`}.`);
    results.push(r);
  }
  const line = resultLine(results);
  log(line);
  out.line(line);
  return results;
}

/** Appends timestamped lines to the setup log (user-only file). A log that cannot be written never stops setup. */
function setupLog(file: string, now: () => number): (line: string) => void {
  return (line) => {
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, `${new Date(now()).toISOString()} ${line}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    } catch {
      // the terminal line still tells the outcome
    }
  };
}

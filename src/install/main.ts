// `onepeek-owl-setup install|uninstall [--tool=<id>]` (AIP-J6): writes or removes OnePeek Owl's hook entries in each found
// tool's own user-level hook file. It takes no content: only the verb and an optional known tool id.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HookCommand } from "../adapters/hookfiles.js";
import { isToolId, type ToolId } from "../adapters/types.js";
import { defaultPaths } from "../paths.js";
import { pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import { install, uninstall } from "./index.js";
import { owlBase, pruneCopies } from "./home.js";
import { readJson } from "../state/store.js";

export const USAGE = "Usage: onepeek-owl-setup <install|uninstall> [--tool=<id>]";

/** The command each tool's hook runs: this Node and this build's hook entry, naming the tool. */
export function quotable(...paths: string[]): boolean {
  return !paths.some((p) => /["\r\n]/.test(p)); // a path a shell line cannot quote safely
}

export function hookCommand(node: string, script: string, tool: ToolId): HookCommand | undefined {
  if (!quotable(node, script)) return undefined;
  return { sh: `"${node}" "${script}" --tool=${tool}`, ps: `& "${node}" "${script}" --tool=${tool}` };
}

export function parseSetupArgs(argv: string[]): { verb: "install" | "uninstall"; only?: ToolId } | { error: string } {
  const [verb, ...rest] = argv;
  if (verb !== "install" && verb !== "uninstall") return { error: USAGE };
  if (rest.length > 1 || (rest.length === 1 && !rest[0]!.startsWith("--tool="))) return { error: USAGE };
  if (rest.length === 0) return { verb };
  const id = rest[0]!.slice("--tool=".length);
  return isToolId(id) ? { verb, only: id } : { error: "Unknown tool. This tool takes no content." };
}

function main(): number {
  const a = parseSetupArgs(process.argv.slice(2));
  const out = (s: string): void => void process.stdout.write(s + "\n");
  if ("error" in a) {
    out(a.error);
    return 2;
  }
  const opts = { env: pickEnv(TOOL_HOME_ENV), listFile: join(defaultPaths().root, "installed-hooks.json"), out, ...(a.only ? { only: a.only } : {}) };
  if (a.verb === "uninstall") {
    uninstall(opts);
    pruneCopies(owlBase(), readJson<{ written?: { cmd?: HookCommand }[] }>(opts.listFile, {}).written?.map((w) => w.cmd?.sh ?? "") ?? []);
    return 0;
  }
  const script = fileURLToPath(new URL("../hook/enqueue.js", import.meta.url));
  if (!quotable(process.execPath, script)) {
    out("The install path holds a quote or line break, which a hook command cannot carry. Nothing was changed.");
    return 1;
  }
  install({ ...opts, command: (tool) => hookCommand(process.execPath, script, tool)! });
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = main();
  } catch {
    process.stdout.write("Something went wrong. Files already written are listed above; run uninstall to remove them.\n");
    process.exitCode = 1;
  }
}

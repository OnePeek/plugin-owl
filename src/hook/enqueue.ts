// The one hook entry (LLD §5.2, rules B1, C1). It only appends one line to a local queue file and, on a closing event,
// starts the helper detached. It never reads the transcript, never touches the network or a model, never prints on
// failure, and ALWAYS exits 0 so it can never break the person's session. Imports are builtin and tiny on purpose
// (latency budget: p95 under 50 ms added).
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPaths, type Paths } from "../paths.js";
import { adapterFor } from "../adapters/index.js";
import { DEFAULT_TOOL, isToolId, type Adapter } from "../adapters/types.js";
import { isOff } from "../state/off.js";
import { DRAIN_ENV, pickEnv } from "../state/env.js";
import { captureAllowed, projectKey, readState, writeState } from "../state/store.js";

const CLOSING = new Set(["start", "compact", "end"]);

export const NOTICE =
  "OnePeek work log is on: it counts your AI-assisted activity and, only if you said yes at connect, sends short cleaned summaries after a 10 minute hold. " +
  "Pause with /onepeek-pause, stop with /onepeek-off, see pending items with /onepeek-preview.";

function readStdin(): string {
  try {
    return readFileSync(0, "utf8").slice(0, 262144);
  } catch {
    return "";
  }
}

/** The hook names its tool with one `--tool=<id>` argument (the installer writes it); none means the default tool. */
export function toolAdapter(argv: string[]): Adapter | undefined {
  const flag = argv.find((a) => a.startsWith("--tool="));
  if (flag === undefined) return adapterFor(DEFAULT_TOOL);
  const id = flag.slice("--tool=".length);
  return isToolId(id) ? adapterFor(id) : undefined;
}

export function handle(raw: string, home: Paths = defaultPaths(), helperJs = fileURLToPath(new URL("../cli/drain.js", import.meta.url)), adapter: Adapter | undefined = adapterFor(DEFAULT_TOOL)): string | undefined {
  if (!adapter) return undefined;
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) return undefined;
  const hook = adapter.hookInput(ev); // drops every field but these (AIP-J5)
  if (!hook) return undefined;
  const { event: name, sessionId: sid, cwd, transcriptPath: transcript } = hook;

  if (isOff(home)) return undefined;
  const state = readState(home.stateFile);
  if (!captureAllowed(state, projectKey(cwd))) return undefined;

  mkdirSync(home.queueDir, { recursive: true, mode: 0o700 });
  const file = join(home.queueDir, `${sid}.jsonl`);
  appendFileSync(file, JSON.stringify({ e: name, ts: Date.now(), cwd, tp: transcript, ...(hook.model ? { m: hook.model } : {}) }) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);

  if (CLOSING.has(name)) {
    const child = spawn(process.execPath, [helperJs, `--tool=${adapter.id}`], { detached: true, stdio: "ignore", env: pickEnv(DRAIN_ENV) });
    child.on("error", () => undefined);
    child.unref();
  }

  if (name === "start" && !state.notice_shown) {
    state.notice_shown = true;
    writeState(home.stateFile, state);
    return JSON.stringify({ systemMessage: NOTICE });
  }
  return undefined;
}

function main(): void {
  if (process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1") return; // E2: the helper's own headless run never logs itself
  try {
    const adapter = toolAdapter(process.argv.slice(2));
    if (!adapter) return;
    const out = handle(readStdin(), defaultPaths(adapter.id), undefined, adapter);
    if (out) process.stdout.write(out + "\n");
  } catch {
    // never fail the person's session
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
  process.exitCode = 0;
}

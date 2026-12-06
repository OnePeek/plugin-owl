// What the hook adds to an empty Node start, measured so that a busy computer does not decide the answer. Each hook run is
// paired with an empty start made right next to it (which of the two goes first alternates), so both feel the same load. Each
// round gives p95(hook) - p95(empty); the median of the rounds is the result, so a burst of load in a round or two does not count.
// The budget (LLD §14) is in laptop milliseconds. A slower machine (a GitHub-hosted runner is about twice as slow) makes every start
// slower, the hook's too, so the limit scales by how much slower this machine's empty start is than the reference laptop's; it is
// never tighter than the budget. A hook that gets slower still fails on every machine: the ratio to the empty start is what counts.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathsFor } from "../../src/paths.js";
import { setChoice } from "../../src/project/choices.js";
import { projectOf } from "../../src/project/key.js";
import { Box, writeBinding } from "../../src/state/store.js";
import { repoRoot } from "./paths.js";

const ROUNDS = 5;
const PER_ROUND = 20;
/** LLD §14: the most the hook may add at p95, in ms on the reference laptop. */
export const LIMIT_MS = 50;
/** The median empty Node start on the reference laptop (Apple M4 Pro, Node 24: 19 ms measured 12-06), in ms. */
export const REFERENCE_EMPTY_MS = 20;

const at = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * q) - 1] as number;

export interface Added {
  /** Median over the rounds of p95(hook) - p95(empty start). */
  ms: number;
  rounds: number[];
  /** p95 of the whole hook run, over all rounds. */
  total: number;
  /** This machine's median empty Node start over its reference (at least 1). */
  speed: number;
  /** LIMIT_MS scaled by `speed`: the most this machine's measure may be. */
  limit: number;
}

/** Signed in with a yes to insights, in an included git project: the hook then does all its work. Returns the project folder. */
export function signIn(home: string): string {
  const cwd = join(realpathSync(home), "shop");
  mkdirSync(cwd);
  execFileSync("git", ["init", "-q", cwd], { env: { PATH: process.env["PATH"] ?? "", HOME: home } });
  const paths = pathsFor(join(home, ".onepeek", "worklog"));
  mkdirSync(paths.root, { recursive: true });
  writeFileSync(paths.vaultFile, "{}"); // the hook only looks whether it is there
  writeFileSync(join(paths.root, "running"), ""); // as connect leaves it
  writeBinding(paths, { installId: "install-1", accountId: "account-1", consent: true, consentVersion: "v1" });
  setChoice(Box.open(paths)!, projectOf(cwd)!, true, Date.now());
  return cwd;
}

/** `preload(i)`: Node arguments put before the hook on run `i`. `pauseMs`: lets a helper the hook started end first. `before`: makes each run's own
 * state, untimed, and gives the fields its event has; `after` checks it. */
export function addedByHook(event: string, opts: { signedIn?: boolean; pauseMs?: number; preload?: (i: number) => string[]; script?: string; before?: (home: string) => Record<string, unknown>; after?: (home: string) => void } = {}): Added {
  const home = mkdtempSync(join(tmpdir(), "owl-lat-"));
  const cwd = opts.signedIn ? signIn(home) : "/work/shop";
  const script = opts.script ?? join(repoRoot(), "dist", "src", "hook", "enqueue.js");
  const env = { PATH: process.env["PATH"] ?? "", HOME: home, ...(opts.before ? { CLAUDE_CODE_ENTRYPOINT: "cli" } : {}) }; // a box event counts only with a person there
  const time = (args: string[], input: string): number => {
    const t = process.hrtime.bigint();
    const r = spawnSync(process.execPath, args, { input, env, stdio: ["pipe", "ignore", "ignore"], timeout: 10_000 });
    if (r.status !== 0) throw new Error(`the timed process failed: ${r.error?.message ?? r.signal ?? r.status}`);
    return Number(process.hrtime.bigint() - t) / 1e6;
  };
  const empty = (): number => time(["-e", ""], "");
  const hook = (i: number): number => {
    const more = opts.before?.(home) ?? {};
    const ms = time([...(opts.preload?.(i) ?? []), script], JSON.stringify({ hook_event_name: event, session_id: `lat-${i % 5}`, cwd, stop_hook_active: false, transcript_path: "/x/y.jsonl", ...more }));
    if (opts.pauseMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, opts.pauseMs);
    opts.after?.(home);
    return ms;
  };
  for (let i = 0; i < 5; i++) hook(1); // warm up
  const all: number[] = [];
  const empties: number[] = [];
  const rounds: number[] = [];
  for (let r = 0; r < ROUNDS; r++) {
    const base: number[] = [];
    const own: number[] = [];
    for (let i = 0; i < PER_ROUND; i++) {
      if (i % 2 === 0) base.push(empty());
      own.push(hook(i));
      if (i % 2 === 1) base.push(empty());
    }
    all.push(...own);
    empties.push(...base);
    rounds.push(at(own, 0.95) - at(base, 0.95));
  }
  const speed = Math.max(1, at(empties, 0.5) / REFERENCE_EMPTY_MS);
  return { ms: at(rounds, 0.5), rounds, total: at(all, 0.95), speed, limit: LIMIT_MS * speed };
}

export const shown = (name: string, a: Added): string =>
  `${name} adds ${a.ms.toFixed(1)} ms at p95 (rounds ${a.rounds.map((x) => x.toFixed(1)).join(", ")}; whole run ${a.total.toFixed(1)} ms; limit ${a.limit.toFixed(1)} ms = ${LIMIT_MS} x machine ${a.speed.toFixed(2)})`;

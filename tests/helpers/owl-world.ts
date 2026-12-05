// A helper world for the Owl v3 fault tests: a temp Owl folder signed in (so the sealed review store opens), and fakes for
// every helper port. Each fake records what it was asked and answers what the test sets. Invented data only.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitExec } from "../../src/git/log.js";
import { Helper, type HelperDeps } from "../../src/helper/main.js";
import type { Delivery, GitEmailsEnd, HeartbeatAnswer, HeartbeatBody, HeartbeatEnd, Local, Outbox, ProjectCoverage } from "../../src/helper/ports.js";
import { Ledger } from "../../src/jobs/ledger.js";
import type { Report } from "../../src/jobs/states.js";
import { WaitingStore } from "../../src/jobs/waiting.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import type { RunEnd, Runner, Spawned } from "../../src/run/launch.js";
import { Box, writeBinding } from "../../src/state/store.js";

export const KEY = Buffer.alloc(32, 7).toString("base64url");
export const DAY = 86_400_000;

export class FakeServer {
  bodies: HeartbeatBody[] = [];
  next: HeartbeatEnd | undefined;
  projects: ProjectCoverage[] = [];
  acked: string[] = [];
  key = KEY;
  /** The answer's `insight_interval_seconds` (LLD 4e); undefined: absent. */
  interval: number | undefined;
  gitEmails?: () => Promise<GitEmailsEnd>;
  constructor(public time: () => number) {}
  answer(): HeartbeatAnswer {
    const t = new Date(this.time()).toISOString();
    return { project_key: this.key, server_time: t, server_date: t.slice(0, 10), projects: this.projects, acked_job_ids: this.acked, ...(this.interval !== undefined ? { insight_interval_seconds: this.interval } : {}) };
  }
  async heartbeat(body: HeartbeatBody): Promise<HeartbeatEnd> {
    this.bodies.push(body);
    const n = this.next;
    return n ?? { kind: "ok", answer: this.answer() };
  }
  disconnects = 0;
  async disconnect(): Promise<{ kind: "done" }> {
    this.disconnects += 1;
    return { kind: "done" };
  }
}

export class FakeOutbox implements Outbox {
  put_: { id: string; report: Report }[] = [];
  stored = new Map<string, Report>();
  answer: (id: string) => Delivery["kind"] | { refused: string } = () => "acked";
  problem: "needs_signin" | "disconnected" | undefined;
  failPut: NodeJS.ErrnoException | undefined;
  put(job: { id: string }, report: Report): void {
    if (this.failPut) throw this.failPut;
    this.put_.push({ id: job.id, report });
    this.stored.set(job.id, report);
  }
  has(id: string): boolean {
    return this.stored.has(id);
  }
  async drain(): Promise<{ deliveries: Delivery[]; problem?: "needs_signin" | "disconnected" }> {
    const deliveries: Delivery[] = [];
    for (const id of [...this.stored.keys()]) {
      const a = this.answer(id);
      if (a === "acked") (deliveries.push({ job_id: id, kind: "acked" }), this.stored.delete(id));
      else if (a === "later") deliveries.push({ job_id: id, kind: "later" });
      else if (typeof a === "object") (deliveries.push({ job_id: id, kind: "refused", code: a.refused as never }), this.stored.delete(id));
    }
    return { deliveries, ...(this.problem ? { problem: this.problem } : {}) };
  }
}

export class FakeRunner {
  calls: Spawned[] = [];
  ends: RunEnd[] = [];
  readonly fn: Runner = async (s) => {
    this.calls.push(s);
    return this.ends.shift() ?? { kind: "answer", stdout: answer([]) };
  };
}

export const answer = (items: { topic: string; text: string; ask_user: boolean }[]): string => JSON.stringify({ type: "result", is_error: false, structured_output: { items, skills: ["TypeScript"] } });

export interface World {
  dir: string;
  paths: Paths;
  clock: { t: number };
  server: FakeServer;
  outbox: FakeOutbox;
  runner: FakeRunner;
  local: Local & { key?: string; isPaused: boolean; signedIn: boolean; version: string; labels: { root: string; label: string; set_at: string }[]; adopted: { root: string; label: string }[] };
  waiting: WaitingStore;
  git: GitExec & { calls: string[][] };
  ledger: () => Ledger;
  helper: (over?: Partial<HelperDeps>) => Helper;
}

/** One included project at `/work/app` (no origin: the ref is keyed on the path), included on 2026-12-01. */
export function world(start = "2026-12-04T09:00:00Z", laptopSkewMs = 0): World {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-helper-")));
  const paths = pathsFor(join(dir, "worklog"));
  mkdirSync(paths.root, { recursive: true });
  writeFileSync(paths.vaultFile, "{}");
  writeBinding(paths, { installId: "inst-1", accountId: "acct-1", consent: true, consentVersion: "ai-plugin-insights-1" });
  const clock = { t: Date.parse(start) };
  const server = new FakeServer(() => clock.t);
  const local: World["local"] = {
    key: undefined,
    isPaused: false,
    signedIn: true,
    version: "0.3.0",
    identity() {
      return this.signedIn ? { account_ref: "acct-ref-1", install_id: "inst-1" } : undefined;
    },
    projectKey() {
      return this.key;
    },
    saveProjectKey(k: string) {
      this.key = k;
    },
    projects: () => [{ root: "/work/app", included_on: "2026-12-01" }],
    paused() {
      return this.isPaused;
    },
    nextHourlyAt: () => undefined,
    labels: [] as { root: string; label: string; set_at: string }[],
    adopted: [] as { root: string; label: string }[],
    pendingLabels() {
      return this.labels;
    },
    labelsAnswered(sent: { root: string; set_at: string }[], answered: { root: string; label: string }[]) {
      this.labels = this.labels.filter((l) => !sent.some((s) => s.root === l.root && s.set_at === l.set_at));
      this.adopted.push(...answered);
    },
    get pluginVersion() {
      return this.version;
    },
  };
  const calls: string[][] = [];
  const git = Object.assign(async (args: readonly string[]) => {
    calls.push([...args]);
    if (args.includes("config")) return "me@example.test\n";
    if (args.includes("log")) return "2026-11-20T10:00:00+00:00\x1fAdd search page\n 3 files changed\n";
    return undefined;
  }, { calls });
  const runner = new FakeRunner();
  const outbox = new FakeOutbox();
  const waiting = new WaitingStore(Box.open(paths)!);
  const w: World = {
    dir, paths, clock, server, outbox, runner, local, waiting, git,
    ledger: () => new Ledger(paths.jobsDir),
    helper: (over = {}) =>
      new Helper({
        paths, local, server, outbox, waiting, git,
        run: { runner: runner.fn, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin", ONEPEEK_WORKLOG_INTERNAL: "1" }, templates: { past: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}", daily: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}" }, reported: () => [] },
        localNow: () => clock.t + laptopSkewMs,
        alive: () => true,
        ...over,
      }),
  };
  return w;
}

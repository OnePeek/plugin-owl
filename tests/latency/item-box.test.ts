// The same limit when Claude shows a box of four waiting items, and when the person answers it (LLD §14). The helper the answer
// starts is an empty program here: the hook never waits for it, and a test never reaches a key store.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { onAsk } from "../../src/hook/ask.js";
import { Drafts } from "../../src/insight/drafts.js";
import { saveInsight } from "../../src/insight/save.js";
import { saveDeps } from "../../src/mcp/wire.js";
import { openToken } from "../../src/ask/token.js";
import { pathsFor } from "../../src/paths.js";
import { allChoices, yesOf } from "../../src/project/choices.js";
import type { BoxQuestion } from "../../src/project/question.js";
import { Box } from "../../src/state/store.js";
import { addedByHook, LIMIT_MS, shown, signIn } from "../helpers/latency.js";
import { repoRoot } from "../helpers/paths.js";

const KEY = Buffer.alloc(32, 7);
const SID = "lat-box";

/** The four-item box, offered by a real save. */
async function offer(home: string): Promise<BoxQuestion[]> {
  const paths = pathsFor(join(home, ".onepeek", "worklog"));
  const box = Box.open(paths)!;
  const c = allChoices(box)[0]!;
  const now = Date.now();
  const about = { projectId: c.ref, sessionId: SID, source: "hourly", periodStart: "2026-11-20", periodEnd: "2026-11-20", installId: box.who.installId, accountId: box.who.accountId, consentVersion: box.who.consentVersion, createdAt: now, yes: yesOf(c) } as const;
  await new Drafts(join(paths.root, "insight"), async () => KEY).change(box.who, (l) => {
    for (let i = 0; i < 4; i++) l.waiting.push({ ...about, id: `item-${i}`, topic: "quality", text: `Checked the ${["first", "second", "third", "fourth"][i]} slow path with care.` });
  });
  const token = openToken({ projectId: c.ref, sessionId: SID, sessionRef: "ref", source: "hourly", periodStart: "2026-11-20", periodEnd: "2026-11-20", now, paths });
  const r = await saveInsight(saveDeps(paths, Date.now, async () => KEY), { token, items: [] });
  const qs = (r as { offer?: BoxQuestion[] }).offer ?? [];
  assert.equal(qs.length, 4);
  return qs;
}

/** The built hook with an empty helper beside it. */
function hookCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "owl-lat-hook-"));
  cpSync(join(repoRoot(), "dist", "src"), join(dir, "dist", "src"), { recursive: true });
  cpSync(join(repoRoot(), "dist", "build-info.json"), join(dir, "dist", "build-info.json"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "dist", "src", "cli", "drain.js"), "");
  return join(dir, "dist", "src", "hook", "enqueue.js");
}

for (const event of ["PreToolUse", "PostToolUse"]) {
  test(`test_hook_item_box_latency_p95: ${event} of an item box adds under ${LIMIT_MS} ms at p95`, async () => {
    // the runner is not async: one signed-in home with an offer is made first, and its files are copied for every run
    const seed = mkdtempSync(join(tmpdir(), "owl-lat-seed-"));
    signIn(seed);
    const qs = await offer(seed);
    const ask = join(seed, ".onepeek", "worklog", "ask");
    let runs = 0;
    const a = addedByHook(event, {
      signedIn: true,
      pauseMs: event === "PostToolUse" ? 60 : 0,
      script: hookCopy(),
      before: (home) => {
        const at = join(home, ".onepeek", "worklog", "ask");
        runs++;
        if (existsSync(at)) rmSync(at, { recursive: true, force: true, maxRetries: 5 });
        cpSync(ask, at, { recursive: true });
        const call = { tool_name: "AskUserQuestion", tool_use_id: "call-1", session_id: SID, tool_input: { questions: qs } };
        if (event === "PreToolUse") return call;
        assert.equal(onAsk({ hook_event_name: "PreToolUse", ...call }, pathsFor(join(home, ".onepeek", "worklog")), true), undefined);
        return { ...call, tool_response: { questions: qs, answers: Object.fromEntries(qs.map((q) => [q.question, "Yes"])) } };
      },
      after: (home) => {
        const done = readdirSync(join(home, ".onepeek", "worklog", "ask", "items")).filter((f) => !f.endsWith(".tmp"));
        assert.equal(done.length, event === "PreToolUse" ? 2 : 3, "the hook did its work in every run");
      },
    });
    assert.ok(runs > 100);
    console.log(shown(`item box ${event}`, a));
    assert.ok(a.ms < LIMIT_MS, shown(event, a));
  });
}

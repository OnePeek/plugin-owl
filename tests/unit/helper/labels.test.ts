// Project labels: one module for the rules (src/project/label.ts) and one store, the person's choice (src/project/choices.ts).
// The heartbeat carries a label only when it was set on this device since the last answer, then adopts the answer's label.
// Invented data.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statusFile } from "../../../src/helper/heartbeat.js";
import { choiceOf, labelsAnswered, pendingLabels, renameChoice, setChoice } from "../../../src/project/choices.js";
import { Box } from "../../../src/state/store.js";
import { KEY, world } from "../../helpers/owl-world.js";

const APP = { key: "key-app", name: "app", path: "/work/app", kind: "git" as const };
const T0 = Date.parse("2026-12-04T09:00:00Z");

test("one label module: the helper's copy of the rules and its separate label store are gone", () => {
  const src = join(import.meta.dirname, "../../../../src"); // the sources, not dist (a stale build may keep old files)
  assert.ok(existsSync(join(src, "project/label.ts")));
  assert.ok(!existsSync(join(src, "project/label-local.ts")) && !existsSync(join(src, "helper/labels.ts")));
});

test("label store: a rename is pending until an answer carried it; a newer change is kept over the answer; web renames are adopted", () => {
  const w = world();
  const box = Box.open(w.paths)!;
  setChoice(box, APP, true, T0);
  assert.equal(renameChoice(box, APP.key, "a/b", T0), false);
  assert.equal(choiceOf(box, APP.key)?.label, undefined);
  assert.ok(renameChoice(box, APP.key, " Shop ", T0));
  assert.deepEqual(pendingLabels(box), [{ root: "/work/app", label: "Shop", set_at: "2026-12-04T09:00:00.000Z" }]);
  renameChoice(box, APP.key, "Shop 2", T0 + 300_000); // changed again while the heartbeat was out
  labelsAnswered(box, [{ root: "/work/app", set_at: "2026-12-04T09:00:00.000Z" }], [{ root: "/work/app", label: "Shop" }]);
  assert.deepEqual([choiceOf(box, APP.key)?.label, pendingLabels(box).length], ["Shop 2", 1]);
  labelsAnswered(box, [{ root: "/work/app", set_at: "2026-12-04T09:05:00.000Z" }], []);
  assert.equal(pendingLabels(box).length, 0);
  labelsAnswered(box, [], [{ root: "/work/app", label: "Renamed on web" }, { root: "/work/app", label: "bad/one" }]);
  assert.deepEqual([choiceOf(box, APP.key)?.label, pendingLabels(box).length], ["Renamed on web", 0]);
});

test("label store: an answer never touches a project that was turned off, and keeps its No", () => {
  const w = world();
  const box = Box.open(w.paths)!;
  setChoice(box, APP, true, T0);
  renameChoice(box, APP.key, "Shop", T0);
  setChoice(box, APP, false, T0 + 1);
  assert.equal(pendingLabels(box).length, 0, "an off project sends no label");
  labelsAnswered(box, [{ root: "/work/app", set_at: "2026-12-04T09:00:00.000Z" }], [{ root: "/work/app", label: "From web" }]);
  assert.deepEqual([choiceOf(box, APP.key)?.included, choiceOf(box, APP.key)?.label], [false, "Shop"]);
});

test("heartbeat: no projects before the key; then the label goes once with label_set_at, and the answer's label is adopted", async () => {
  const w = world();
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.server.bodies[0]!.projects, undefined, "no key yet: no refs, no labels");
  assert.equal(w.local.key, KEY);
  w.local.labels = [{ root: "/work/app", label: "Shop", set_at: "2026-12-04T09:00:00Z" }];
  await w.helper().pass({ sessionStart: true });
  const p = w.server.bodies[1]!.projects!;
  assert.equal(p.length, 1);
  assert.deepEqual([p[0]!.label, p[0]!.label_set_at], ["Shop", "2026-12-04T09:00:00Z"]);
  assert.match(p[0]!.project_ref, /^[0-9a-f]{64}$/);
  assert.equal(w.local.labels.length, 0, "sent and answered: no longer pending");
  w.server.projects = [{ project_ref: p[0]!.project_ref, label: "From web", past: "covered", last_daily_date: null, last_hourly_at: null, jobs_today: { daily: 0, past: 0 } }];
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.server.bodies[2]!.projects![0]!.label, undefined, "not set on this device since: no label");
  assert.deepEqual(w.local.adopted.at(-1), { root: "/work/app", label: "From web" });
  const status = readFileSync(statusFile(w.paths.helperDir), "utf8");
  // contract "Local files": status.json lists projects by keyed ref and counts (with past_waiting), never a label
  assert.ok(!status.includes("Shop") && !status.includes("From web") && !status.includes("label"), "the plain status file has no labels");
});

test("heartbeat: a label sent under a key the answer replaces stays pending", async () => {
  const w = world();
  w.local.key = "z".repeat(43);
  w.local.labels = [{ root: "/work/app", label: "Shop", set_at: "2026-12-04T09:00:00Z" }];
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.server.bodies[0]!.projects![0]!.label, "Shop");
  assert.equal(w.local.key, KEY);
  assert.equal(w.local.labels.length, 1);
});

// Project labels on the helper side: the rules (local copy), the sealed store, and the heartbeat carrying a label only
// when it was set on this device since the last answer, then adopting the answer's label. Invented data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { labelOf, labelsAnswered, pendingLabels, setLabel } from "../../../src/helper/labels.js";
import { statusFile } from "../../../src/helper/heartbeat.js";
import { checkLabel, defaultLabel } from "../../../src/project/label-local.js";
import { Box } from "../../../src/state/store.js";
import { KEY, world } from "../../helpers/owl-world.js";

test("label rules: 1-60 after trim, no control chars, no slashes or ://, not only dots; default falls back to Project <n>", () => {
  assert.equal(checkLabel("  shop  "), "shop");
  for (const bad of ["", "   ", "a/b", "a\\b", "https://x", "..", "a\u0007b", "x".repeat(61)]) assert.equal(checkLabel(bad), undefined, bad);
  assert.equal(checkLabel("x".repeat(60))?.length, 60);
  assert.equal(defaultLabel("shop", 0), "shop");
  assert.equal(defaultLabel("...", 2), "Project 3");
  assert.equal(defaultLabel("y".repeat(80), 0), "y".repeat(60));
});

test("label store: set is pending until an answer carried it; a newer change is kept over the answer", () => {
  const w = world();
  const box = Box.open(w.paths)!;
  assert.equal(setLabel(box, "/work/app", "a/b", "2026-12-04T09:00:00Z"), false);
  assert.equal(labelOf(box, "/work/app"), undefined);
  assert.ok(setLabel(box, "/work/app", " Shop ", "2026-12-04T09:00:00Z"));
  assert.deepEqual(pendingLabels(box).map((l) => [l.label, l.set_at]), [["Shop", "2026-12-04T09:00:00Z"]]);
  setLabel(box, "/work/app", "Shop 2", "2026-12-04T09:05:00Z"); // changed again while the heartbeat was out
  labelsAnswered(box, [{ root: "/work/app", set_at: "2026-12-04T09:00:00Z" }], [{ root: "/work/app", label: "Shop" }]);
  assert.deepEqual([labelOf(box, "/work/app")?.label, labelOf(box, "/work/app")?.pending], ["Shop 2", true]);
  labelsAnswered(box, [{ root: "/work/app", set_at: "2026-12-04T09:05:00Z" }], []);
  assert.equal(pendingLabels(box).length, 0);
  labelsAnswered(box, [], [{ root: "/work/app", label: "Renamed on web" }]);
  assert.deepEqual([labelOf(box, "/work/app")?.label, labelOf(box, "/work/app")?.pending], ["Renamed on web", false]);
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
  assert.ok(!status.includes("projects") && !status.includes("Shop") && !status.includes("From web"), "the plain status file has no projects or labels");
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

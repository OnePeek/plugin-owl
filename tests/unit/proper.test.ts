import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { properHit } from "../../src/clean/proper.js";
import { NO_V3_NAMES, screenV3, screenWhole } from "../../src/clean/v3.js";
import { readForm, readNames } from "../../src/insight/form.js";
import { readItems } from "../../src/run/answer.js";
import { repoRoot } from "../helpers/paths.js";

const V = JSON.parse(readFileSync(join(repoRoot(), "tests/fixtures/ai_plugin_proper_vectors.json"), "utf8")) as { kept: string[]; dropped: string[]; kept_with_skills: { text: string; skills: string[] }[] };
const item = (text: string) => ({ topic: "highlight", text, ask_user: false });

test("test_private_names: an ordinary insight with public technologies is never dropped", () => {
  assert.deepEqual(V.kept.filter((t) => properHit(t)), []);
  // the whole device screen agrees: none of them is held by an older rule either
  assert.deepEqual(V.kept.filter((t) => screenV3(t, NO_V3_NAMES, { declared: [], skills: [] }) !== null), []);
});

test("test_private_names: an unknown capitalised name drops the item", () => {
  assert.deepEqual(V.dropped.filter((t) => !properHit(t)), []);
  for (const t of V.dropped) assert.equal(screenV3(t, NO_V3_NAMES, { declared: [], skills: [] }), "content_held");
});

test("test_private_names: a technology the list does not know passes only as one of the answer's skills", () => {
  for (const v of V.kept_with_skills) {
    assert.equal(properHit(v.text), true);
    assert.equal(properHit(v.text, v.skills), false);
  }
});

test("test_private_names: the rule runs only with the whole answer, so the vectors shared with the server keep their answers", () => {
  assert.equal(screenV3("Migrated Hydra to the new queue."), null);
  assert.equal(screenV3("Hydra", NO_V3_NAMES, { declared: [] }), null); // a skill is not read by the capitalised rule
});

test("test_private_names: a declared name drops every item and skill that holds it, in any case and with any separator", () => {
  const items = [item("Sped up the quiet lantern importer."), item("Rewrote the quietlantern sync."), item("Fixed QUIET_LANTERN retries."), item("Added retries to the importer.")];
  const got = screenWhole(items, ["Python", "Quiet-Lantern"], ["quiet lantern"]);
  assert.deepEqual(got.items.map((i) => i.text), ["Added retries to the importer."]);
  assert.deepEqual(got.skills, ["Python"]);
});

test("test_private_names: a skill that was dropped cannot vouch for a name in a text", () => {
  const got = screenWhole([item("Ported the scheduler to Hydra.")], ["Hydra"], ["hydra"]);
  assert.deepEqual(got, { items: [], skills: [] });
});

test("test_private_names: the form takes at most 30 names of 2 to 60 characters and refuses anything else", () => {
  const T = "t".repeat(43);
  const form = (private_names: unknown) => readForm({ token: T, items: [item("One small step.")], private_names });
  const ok = form(["Hydra", " Priya Raman "]);
  assert.ok(ok.ok);
  assert.deepEqual(ok.form.private_names, ["Hydra", "Priya Raman"]);
  const none = readForm({ token: T, items: [item("One small step.")] });
  assert.ok(none.ok);
  assert.deepEqual(none.form.private_names, []);
  for (const bad of ["Hydra", [1], ["a"], ["x".repeat(61)], Array.from({ length: 31 }, (_, i) => `name${i}`)]) assert.equal(form(bad).ok, false);
  assert.equal(readNames(undefined)?.length, 0);
});

test("test_private_names: the hidden run's answer carries the names; a list Owl cannot read makes the answer unparsed", () => {
  const base = { items: [item("One small step.")], author_unknown: false };
  assert.deepEqual(readItems({ ...base, private_names: ["Hydra"] })?.private_names, ["Hydra"]);
  assert.deepEqual(readItems(base)?.private_names, []);
  assert.equal(readItems({ ...base, private_names: "Hydra" }), undefined);
});

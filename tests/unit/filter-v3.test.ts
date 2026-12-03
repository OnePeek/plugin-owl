import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { NO_V3_NAMES, screenV3 } from "../../src/clean/v3.js";
import { readForm } from "../../src/insight/form.js";
import { repoRoot } from "../helpers/paths.js";

const bytes = readFileSync(join(repoRoot(), "tests/fixtures/ai_plugin_v3_text_vectors.json"));
/** The backend pins the same value (connector_sync_pipeline/tests/test_v3_vectors.py). */
const SHA256 = "1ee7ff2ea68f454292e1899aadcda26938b52edb0648fbd34cc274d1f73b5c3a";
const V = JSON.parse(bytes.toString("utf8")) as Record<string, Record<string, never>[]>;
const D = JSON.parse(readFileSync(join(repoRoot(), "tests/fixtures/ai_plugin_v3_device_vectors.json"), "utf8")) as Record<string, Record<string, never>[]>;

const T = "t".repeat(43);
const item = (text: string, topic = "highlight") => ({ topic, text, ask_user: false });
/** The whole device answer: the form first, then the filter. */
function answer(over: Record<string, unknown>): string | null {
  const f = readForm({ token: T, items: [item("One small step.")], skills: [], commit_ids: [], ...over });
  if (!f.ok) return "schema_invalid";
  for (const t of [...f.form.items.map((i) => i.text), ...f.form.skills]) {
    const hit = screenV3(t);
    if (hit) return hit;
  }
  return null;
}

test("test_filter_shared_vectors: the file is the one the backend pins", () => {
  assert.equal(createHash("sha256").update(bytes).digest("hex"), SHA256);
});

test("test_filter_shared_vectors: every text, length, topic count and skill gets the server's answer", () => {
  const wrong: unknown[] = [];
  const see = (v: Record<string, unknown>, got: string | null) => got === v["answer"] || wrong.push([v, got]);
  for (const v of V["texts"]!) see(v, answer({ items: [item(v["text"]!)] }));
  for (const v of V["lengths"]!) {
    assert.equal([...(v["text"]! as string)].length, v["code_points"]);
    see(v, answer({ items: [item(v["text"]!)] }));
  }
  for (const v of V["topic_counts"]!) see(v, answer({ items: ["highlight", "skill", "quality"].flatMap((t) => Array.from({ length: v[t] as unknown as number }, () => item("One small step.", t))) }));
  for (const v of V["skills"]!) see(v, answer({ skills: [v["skill"]] }));
  assert.deepEqual(wrong, []);
});

test("test_filter_shared_vectors: names only the device knows (learned and off)", () => {
  for (const v of V["device_only"]!) assert.equal(screenV3(v["text"]!, { ...NO_V3_NAMES, learned: v["learned_names"]!, off: v["off_names"]! }), v["answer"], v["text"]);
});

test("device-only vectors: learned, off and blocked names in other spellings", () => {
  const names = (v: Record<string, never>) => ({ learned: v["learned"]!, off: v["off"]!, blocklist: v["blocklist"] ?? [] });
  assert.deepEqual(D["held"]!.filter((v) => screenV3(v["text"]!, names(v)) !== "content_held"), []);
  assert.deepEqual(D["clean"]!.filter((v) => screenV3(v["text"]!, names(v)) !== null), []);
  assert.deepEqual(D["skills_held"]!.filter((v) => screenV3(v["skill"]!, names(v)) !== "content_held"), []);
});

test("the filter stays fast on a full answer of the largest size", () => {
  const text = "Chose bounded retries with jitter because bursts are throttled and moved every lease check into one step ".repeat(6).slice(0, 599) + ".";
  const names = { learned: Array.from({ length: 100 }, (_, i) => `nimbus-harbor${i}`), blocklist: [], off: Array.from({ length: 100 }, (_, i) => `quiet-lantern${i}`) };
  const start = performance.now();
  for (let i = 0; i < 12; i++) screenV3(text, names);
  screenV3("1 ".repeat(300), names);
  screenV3("a-".repeat(300), names);
  assert.ok(performance.now() - start < 3000);
});

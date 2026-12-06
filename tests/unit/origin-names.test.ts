// LLD 4e "Private names": the owner and repository of the origin are learned names. The helper (the only part that runs
// git) seals them per project; every name screen reads them, so a lower-case employer name is held too.
import assert from "node:assert/strict";
import { test } from "node:test";
import { learnNames, readOriginNames, saveOriginNames } from "../../src/clean/learned.js";
import { originNames } from "../../src/helper/origin-names.js";
import { screenV3, screenWhole } from "../../src/clean/v3.js";
import { boxOf, includeShop, SHOP } from "../helpers/draft.js";
import { makeEnv } from "../helpers/env.js";

test("test_private_names: the origin gives its owner and repository, in every URL form, never the host", () => {
  assert.deepEqual(originNames("git@github.com:brightcart/ledgerwise.git"), ["brightcart", "ledgerwise"]);
  assert.deepEqual(originNames("https://user:secret@gitlab.example.test/Brightcart/payments/ledgerwise/"), ["Brightcart", "payments", "ledgerwise"]);
  assert.deepEqual(originNames("ssh://git@bitbucket.org/brightcart/ledgerwise"), ["brightcart", "ledgerwise"]);
  assert.deepEqual(originNames(undefined), []);
  assert.deepEqual(originNames("/srv/git"), []);
  // a public technology stays writable for the people who build it; a name too short or of other characters is no name
  assert.deepEqual(originNames("https://github.com/kubernetes/kubernetes"), []);
  assert.deepEqual(originNames("https://github.com/abc/my%20repo"), []);
});

test("test_private_names: a learned origin name holds an item and a skill in lower case, where the capitalised rule sees nothing", async () => {
  const names = { ...(await learnNames("", [], originNames("git@github.com:brightcart/ledgerwise.git"))), off: [] };
  assert.deepEqual(names.learned, ["brightcart", "ledgerwise"]);
  assert.equal(screenV3("Rebuilt payments for brightcart."), null, "without the learned name it passes: all lower case");
  const item = (text: string) => ({ topic: "highlight", text });
  const got = screenWhole([item("Rebuilt payments for brightcart."), item("Sped up the ledgerwise import."), item("Added retries to the importer.")], ["Python", "ledgerwise"], [], names);
  assert.deepEqual(got.items.map((i) => i.text), ["Added retries to the importer."]);
  assert.deepEqual(got.skills, ["Python"]);
});

test("test_private_names: the origin names are sealed for this account and read back; nothing is written for a project without one", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  const box = boxOf(env.ctx);
  saveOriginNames(box, SHOP.key, []);
  assert.deepEqual(readOriginNames(box, SHOP.key), []);
  saveOriginNames(box, SHOP.key, ["brightcart", "ledgerwise"]);
  assert.deepEqual(readOriginNames(box, SHOP.key), ["brightcart", "ledgerwise"]);
  saveOriginNames(box, SHOP.key, []);
  assert.deepEqual(readOriginNames(box, SHOP.key), [], "the origin went: its names go");
});

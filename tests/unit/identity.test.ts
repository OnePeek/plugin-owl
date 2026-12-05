// Per-environment identity (T254, LLD §16): local, preprod and prod Owl install side by side, each with its own plug-in name
// (the command prefix), marketplace, data folder and key store entry. Prod keeps the names it always had.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { IDENTITIES, identity, namesProd, renameForEnv } from "../../src/config.js";
import { defaultPaths } from "../../src/paths.js";
import { PLUGIN_NAME, UNINSTALL_PLUGIN, cmd } from "../../src/words/commands.js";
import { repoRoot } from "../helpers/paths.js";

test("the identity table: prod keeps today's names; local and preprod each have their own", () => {
  assert.deepEqual(IDENTITIES.prod, { marketplace: "onepeek", pluginName: "onepeek-owl", dataDir: "worklog", keyService: "onepeek-worklog" });
  assert.deepEqual(IDENTITIES.preprod, { marketplace: "onepeek-preprod", pluginName: "onepeek-owl-preprod", dataDir: "worklog-preprod", keyService: "onepeek-worklog-preprod" });
  assert.deepEqual(IDENTITIES.local, { marketplace: "onepeek-local", pluginName: "onepeek-owl-local", dataDir: "worklog-local", keyService: "onepeek-worklog-local" });
  for (const k of ["marketplace", "pluginName", "dataDir", "keyService"] as const) assert.equal(new Set(Object.values(IDENTITIES).map((i) => i[k])).size, 3, `${k} differs per env`);
});

test("the prod build (the one tests run) is unchanged: names, commands, data folder", () => {
  assert.equal(identity().pluginName, "onepeek-owl");
  assert.equal(PLUGIN_NAME, "onepeek-owl");
  assert.equal(cmd("connect"), "/onepeek-owl:connect");
  assert.equal(UNINSTALL_PLUGIN, "/plugin uninstall onepeek-owl@onepeek");
  assert.equal(defaultPaths().root, join(homedir(), ".onepeek", "worklog"));
  assert.equal(defaultPaths().sharedOffFile, join(homedir(), ".onepeek", "worklog", "off"));
});

const shipped = (): string[] => {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.(md|json|sh)$/.test(e.name) ? [join(d, e.name)] : []));
  const r = repoRoot();
  return [...walk(join(r, "skills")), ...walk(join(r, "hooks")), join(r, ".claude-plugin", "plugin.json"), join(r, ".claude-plugin", "marketplace.json"), join(r, "README.md")];
};

for (const env of ["local", "preprod"] as const) {
  test(`${env}: every shipped text file names only the ${env} plug-in and data folder`, () => {
    const id = IDENTITIES[env];
    for (const f of shipped()) {
      const out = renameForEnv(readFileSync(f, "utf8"), env);
      assert.equal(namesProd(out), false, `${f} still names prod`);
    }
    const hooks = renameForEnv(readFileSync(join(repoRoot(), "hooks", "hooks.json"), "utf8"), env);
    assert.match(hooks, new RegExp(`"matcher": "${id.pluginName}:\\(connect\\|reset\\|disconnect\\|projects\\)"`));
    const disconnect = renameForEnv(readFileSync(join(repoRoot(), "skills", "disconnect", "SKILL.md"), "utf8"), env);
    assert.match(disconnect, new RegExp(`/plugin uninstall ${id.pluginName}@${id.marketplace}\\.`));
    assert.match(disconnect, new RegExp(`# /${id.pluginName}:disconnect`));
    const noNode = renameForEnv(readFileSync(join(repoRoot(), "hooks", "need-node.sh"), "utf8"), env);
    assert.match(noNode, new RegExp(`\\$HOME/\\.onepeek/${id.dataDir}/no-node`));
    // other names that only start the same stay as they are
    assert.equal(renameForEnv("onepeek-owl-setup and onepeek-worklog-plugin", env), "onepeek-owl-setup and onepeek-worklog-plugin");
  });
}

test("prod: the shipped text is returned unchanged and names prod", () => {
  for (const f of shipped()) assert.equal(renameForEnv(readFileSync(f, "utf8"), "prod"), readFileSync(f, "utf8"));
});

// A local build in a copy of dist (its own build-info), in its own process: what it names, where it keeps data and which
// key store entry it opens. The fake `security` logs its arguments, so the service name is checked as the keychain sees it.
for (const env of ["local", "preprod"] as const) {
  test(`${env} build: commands, data folder and keychain service are its own, never prod's`, () => {
    const id = IDENTITIES[env];
    const dir = mkdtempSync(join(tmpdir(), `owl-id-${env}-`));
    try {
      cpSync(join(repoRoot(), "dist", "src"), join(dir, "dist", "src"), { recursive: true });
      writeFileSync(join(dir, "dist", "build-info.json"), JSON.stringify({ env, apiBase: "http://localhost:1", webBase: "http://localhost:1", pluginVersion: "0.0.0" }));
      writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
      const home = join(dir, "home");
      const script = `
        import { defaultPaths } from "./dist/src/paths.js";
        import { cmd, UNINSTALL_PLUGIN } from "./dist/src/words/commands.js";
        import { pluginEnabled } from "./dist/src/adapters/claude_code/index.js";
        import { readMasterKey } from "./dist/src/keystore/os.js";
        import { mkdirSync, writeFileSync } from "node:fs";
        const p = defaultPaths();
        const calls = [];
        const exec = async (c, a) => (calls.push([c, ...a].join(" ")), { ok: true, out: "${"ab".repeat(32)}" });
        mkdirSync(p.root, { recursive: true });
        writeFileSync(p.root + "/keystore.json", JSON.stringify({ store: "macos-keychain" }));
        await readMasterKey(p.root, "darwin", exec).catch(() => undefined);
        writeFileSync("s-prod.json", JSON.stringify({ enabledPlugins: { "onepeek-owl@onepeek": true } }));
        writeFileSync("s-own.json", JSON.stringify({ enabledPlugins: { "${id.pluginName}@${id.marketplace}": true } }));
        console.log(JSON.stringify({ root: p.root, off: p.sharedOffFile, connect: cmd("connect"), uninstall: UNINSTALL_PLUGIN, calls, prodOn: pluginEnabled("s-prod.json"), ownOn: pluginEnabled("s-own.json") }));
      `;
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8", timeout: 20_000 });
      assert.equal(r.status, 0, r.stderr);
      const o = JSON.parse(r.stdout.trim().split("\n").at(-1)!) as { root: string; off: string; connect: string; uninstall: string; calls: string[]; prodOn: boolean; ownOn: boolean };
      assert.equal(o.root, join(home, ".onepeek", id.dataDir));
      assert.equal(o.off, join(home, ".onepeek", id.dataDir, "off"));
      assert.equal(o.connect, `/${id.pluginName}:connect`);
      assert.equal(o.uninstall, `/plugin uninstall ${id.pluginName}@${id.marketplace}`);
      assert.ok(o.calls.length > 0, "the key store was asked");
      for (const c of o.calls) assert.match(c, new RegExp(`-s ${id.keyService} `), c);
      for (const c of o.calls) assert.doesNotMatch(c, /-s onepeek-worklog /);
      assert.equal(o.prodOn, false, "the prod plug-in being enabled does not count as this env's");
      assert.equal(o.ownOn, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

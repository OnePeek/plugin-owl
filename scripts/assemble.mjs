// Assembles the plug-in folder that one release branch (plugin-local, plugin-preprod, plugin-prod) holds (LLD §16, decision 200).
//   node scripts/assemble.mjs --hash                        prints the hash of the build now in dist/ (the tested build)
//   node scripts/assemble.mjs --env <env> --out <folder>    a clean build for that environment, copied to a new folder
//        [--tested <hash>]          fails unless the assembled build is exactly the tested one
//        [--allowed <hash,hash>]    fails unless the server's allow-list (given by the caller) holds it
// Publishes nothing.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? "") : undefined);
// The same function that fills plugin_build_sha256 in every record, run from the folder itself in its own process.
const hashOf = (dir) => execFileSync(process.execPath, ["--input-type=module", "-e", `import { computeBuildSha256 } from ${JSON.stringify("file://" + join(dir, "dist", "src", "cli", "ctx.js"))}; process.stdout.write(computeBuildSha256());`], { encoding: "utf8" });
const stop = (why) => {
  console.error(why);
  process.exit(1);
};

if (args.includes("--hash")) {
  console.log(hashOf(root));
  process.exit(0);
}
const env = opt("--env");
const out = opt("--out") && resolve(opt("--out"));
if (!["local", "preprod", "prod"].includes(env) || !out) stop("Usage: assemble.mjs --hash | --env <local|preprod|prod> --out <new folder> [--tested <hash>] [--allowed <hash,hash>]");
if (existsSync(out)) stop(`${out} exists already`);

// assembled in a fresh dist, so a file left by an older build can never be shipped
rmSync(join(root, "dist"), { recursive: true, force: true });
execFileSync(process.execPath, [join(root, "scripts", "build.mjs"), "--env", env], { stdio: "inherit" });
mkdirSync(out, { recursive: true });
for (const p of [[".claude-plugin", "plugin.json"], ["dist", "src"], ["dist", "build-info.json"], ["hooks"], ["skills"], ["prompt"], [".mcp.json"], ["LICENSE"], ["NOTICE"], ["README.md"]]) cpSync(join(root, ...p), join(out, ...p), { recursive: true });
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8"));
if (manifest.version !== pkg.version) stop(`plugin.json is ${manifest.version} but package.json is ${pkg.version}`);
// `type: module` is what makes Node run the files; there is nothing to install
writeFileSync(join(out, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, license: pkg.license, type: pkg.type, engines: pkg.engines, private: true }, null, 2) + "\n");
// on a release branch the plug-in is the branch itself
const market = JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8"));
for (const p of market.plugins) p.source = "./";
writeFileSync(join(out, ".claude-plugin", "marketplace.json"), JSON.stringify(market, null, 2) + "\n");

// Per-environment identity (T254, LLD §16): the source names prod (`onepeek-owl@onepeek`, `~/.onepeek/worklog`); a local or
// preprod folder gets its own plug-in name (the command prefix), marketplace name and data folder in every shipped text file,
// so the three install side by side. The JS reads the same table from build-info at run time (src/config.ts IDENTITIES).
const { IDENTITIES, renameForEnv, namesProd } = await import(pathToFileURL(join(root, "dist", "src", "config.js")).href);
const id = IDENTITIES[env];
const rename = (text) => renameForEnv(text, env);
const textFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? textFiles(join(dir, e.name)) : /\.(md|json|sh)$/.test(e.name) ? [join(dir, e.name)] : []));
if (env !== "prod") {
  for (const f of [...textFiles(join(out, "skills")), ...textFiles(join(out, "hooks")), join(out, ".claude-plugin", "plugin.json"), join(out, "README.md")]) writeFileSync(f, rename(readFileSync(f, "utf8")));
  const m = JSON.parse(rename(readFileSync(join(out, ".claude-plugin", "marketplace.json"), "utf8")));
  m.name = id.marketplace;
  writeFileSync(join(out, ".claude-plugin", "marketplace.json"), JSON.stringify(m, null, 2) + "\n");
}
const left = [...textFiles(join(out, "skills")), ...textFiles(join(out, "hooks")), join(out, ".claude-plugin", "plugin.json"), join(out, ".claude-plugin", "marketplace.json")].filter((f) => env !== "prod" && namesProd(readFileSync(f, "utf8")));
if (left.length > 0) stop(`prod names left in the ${env} build: ${left.join(", ")}`);

const hash = hashOf(out);
if (opt("--tested") !== undefined && opt("--tested") !== hash) stop(`the assembled build ${hash} is not the tested build ${opt("--tested")}`);
if (opt("--allowed") !== undefined && !opt("--allowed").split(/[\s,]+/).includes(hash)) stop(`build ${hash} is not on the ${env} server's allow-list: add it there before anyone can install it`);
console.log(hash);

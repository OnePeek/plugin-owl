// The version rule (decision 201): an installed plug-in stays as it is until the version rises. Run by CI on a pull request.
//   node scripts/check-version.mjs --target <ref> [--root <repo>]
// Compares with the newest release tag (v*) this branch holds, or with the target branch when there is none (a base without package.json
// is the first release: nothing to compare with, so it passes). Fails when package.json,
// package-lock.json and plugin.json disagree, when the version falls, or when a shipped file changed and the version did not rise.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? "") : undefined);
const root = opt("--root") ?? join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return "";
  }
};
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
const SHIPPED = [".claude-plugin", "hooks", "skills", "prompt", ".mcp.json", "src", "scripts/build.mjs", "scripts/assemble.mjs", "tsconfig.json", "LICENSE", "NOTICE", "README.md"];
/** What package.json gives the shipped folder: these fields, and the compiler that makes dist/. */
const shippedFields = (p) => JSON.stringify([p.name, p.license, p.type, p.engines, p.devDependencies?.typescript]);
const parts = (v) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "") ?? stop(`"${v}" is not a plain x.y.z version`)).slice(1).map(Number);
const compare = (a, b) => parts(a).reduce((r, n, i) => r || n - parts(b)[i], 0);

const read = (f) => JSON.parse(readFileSync(join(root, f), "utf8"));
const pkg = read("package.json");
const lock = read("package-lock.json");
for (const [f, v] of [["plugin.json", read(".claude-plugin/plugin.json").version], ["package-lock.json", lock.version], ["package-lock.json", lock.packages?.[""]?.version]]) if (v !== pkg.version) stop(`${f} is ${v} but package.json is ${pkg.version}`);

const target = opt("--target");
const base = tryGit("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "HEAD") || (target && tryGit("merge-base", target, "HEAD"));
if (!base) stop("no release tag and no target branch to compare with: give --target <ref>");
// A base without package.json (the release branch before the plug-in's first release) has no earlier version: any version may ship.
if (!tryGit("rev-parse", "--verify", "--quiet", `${base}^{commit}`)) stop(`${base} is not a commit`);
if (tryGit("cat-file", "-t", `${base}:package.json`) !== "blob") {
  console.log(`first release: ${base} has no package.json; version ${pkg.version}: ok`);
  process.exit(0);
}
const was = JSON.parse(git("show", `${base}:package.json`));
const rise = compare(pkg.version, was.version);
if (rise < 0) stop(`the version fell from ${was.version} to ${pkg.version}`);
const changed = git("diff", "--name-only", base, "HEAD", "--", ...SHIPPED).split("\n").filter(Boolean);
if (shippedFields(was) !== shippedFields(pkg)) changed.push("package.json");
if (rise === 0 && changed.length > 0) stop(`shipped files changed since ${base} but the version is still ${pkg.version}: ${changed.join(", ")}`);
console.log(`version ${pkg.version} (${base} has ${was.version}): ok`);

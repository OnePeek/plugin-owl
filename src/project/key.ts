// Which project a folder belongs to (LLD 4a). It reads where git keeps the repository, and no commits. The plain cases start
// no process (the hook's time, LLD §14); anything unusual is asked of git, with one call.
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { pickEnv } from "../state/env.js";
import { sha256 } from "../state/store.js";

export interface Project {
  /** Stays on the device. */
  key: string;
  name: string;
  path: string;
  kind: "git" | "folder";
}

const GIT_ENV = ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT"] as const;
const NAME_MAX = 60;

/** A folder name is somebody's text: one line, plain characters, short. */
export function plainName(s: string): string {
  return s.replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, NAME_MAX) || "this folder";
}

/** The one true spelling, also where the disk does not tell letter case apart (the plain call keeps the case it was given). */
const realFolder = (path: string): string => realpathSync.native(path);

export const folderKey = (real: string): string => sha256(real);

/** A folder and every folder around it. */
export function ancestors(path: string): string[] {
  const out = [path];
  for (let p = path; dirname(p) !== p; ) out.push((p = dirname(p)));
  return out;
}

/** The folder as the hook was told, and the real one: "off here" counts for both. */
export function placesOf(cwd: string): string[] {
  try {
    return [...new Set([realFolder(cwd), cwd])];
  } catch {
    return [cwd];
  }
}

/** The nearest `.git` at or above a folder. Git passes over a broken one; Owl must not. */
function nearestGit(real: string): { path: string; stat: Stats } | undefined {
  for (const p of ancestors(real)) {
    const path = join(p, ".git");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat) return { path, stat };
  }
  return undefined;
}

/** The folder of the project this one is in: for a linked worktree, the worktree's own. */
export function treeOf(cwd: string, p: Project): string {
  try {
    const near = p.kind === "folder" ? undefined : nearestGit(realFolder(cwd));
    return near ? dirname(near.path) : p.path;
  } catch {
    return p.path;
  }
}

const line = (file: string): string => readFileSync(file, "utf8").replace(/[\r\n]+$/, "");
const isDir = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Where a path leads, spelled without `..`. Undefined: a `..` comes after a symlink, so only the disk can say (git is asked). */
function plainPath(base: string, to: string): string | undefined {
  let at = isAbsolute(to) ? to : `${base}/${to}`;
  const parts = at.split("/");
  at = "";
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part !== "..") at = `${at}/${part}`;
    else if (lstatSync(at || "/").isSymbolicLink()) return undefined;
    else at = at.slice(0, Math.max(0, at.lastIndexOf("/")));
  }
  return at || "/";
}

/** The common git folder of a `.git` git itself takes without a question. Undefined: not plain, so git is asked. */
function plainCommon(near: { path: string; stat: Stats }): string | undefined {
  const uid = process.geteuid?.();
  const mine = (path: string): boolean => uid !== undefined && statSync(path).uid === uid; // git refuses another person's
  const tree = dirname(near.path);
  let gitDir = near.path;
  if (near.stat.isFile()) {
    const to = line(near.path).match(/^gitdir: ([^\r\n]+)$/)?.[1];
    if (to === undefined) return undefined;
    const path = plainPath(tree, to);
    if (path === undefined) return undefined;
    gitDir = path;
  } else if (!near.stat.isDirectory()) return undefined;
  if (!mine(tree) || !mine(near.path) || !mine(gitDir)) return undefined;
  const link = join(gitDir, "commondir"); // a linked worktree
  const linked = existsSync(link);
  if (linked && near.stat.isDirectory()) return undefined;
  const common = linked ? plainPath(gitDir, line(link)) : gitDir;
  if (common === undefined) return undefined;
  if (!/^(ref: refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})$/.test(line(join(gitDir, "HEAD")))) return undefined;
  for (const name of ["objects", "refs"]) {
    if (!isDir(join(common, name))) return undefined;
    accessSync(join(common, name), constants.X_OK);
  }
  const config = readFileSync(join(common, "config"), "utf8");
  if (!/^\s*repositoryformatversion\s*=\s*0\s*$/im.test(config) || /repositoryformatversion(?!\s*=\s*0\s*$)|\[\s*(?:extensions|include)/im.test(config)) return undefined;
  return realFolder(common);
}

/** What the files say: the common git folder, or `null` for no repository. Undefined: not plain, so git is asked. */
function fromFiles(real: string): string | null | undefined {
  try {
    for (const p of ancestors(real)) {
      const path = join(p, ".git");
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) return statSync(p).dev === statSync(real).dev ? plainCommon({ path, stat }) : undefined; // git stops at another disk
      if (lstatSync(join(p, "HEAD"), { throwIfNoEntry: false })) return undefined; // maybe a bare repository, or a folder in one
    }
    return null;
  } catch {
    return undefined;
  }
}

/** The common git folder, `null` when the folder is in no repository, undefined when that is not known (then: off). */
function commonDir(cwd: string): string | null | undefined {
  const plain = fromFiles(cwd);
  return plain === undefined ? askGit(cwd) : plain;
}

function askGit(cwd: string): string | null | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd, env: { ...pickEnv(GIT_ENV), LC_ALL: "C" }, encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).replace(/\r?\n$/, "");
    return out ? realFolder(isAbsolute(out) ? out : `${cwd}/${out}`) : undefined;
  } catch (e) {
    const err = e as { status?: number | null; stderr?: string };
    return err.status === 128 && /^fatal: not a git repository \(or any/.test(String(err.stderr ?? "")) ? null : undefined;
  }
}

/** Undefined: the home folder, unclear, or git failed. Such a folder is off, and nobody is asked about it. */
export function projectOf(cwd: string, home: string = homedir()): Project | undefined {
  if (!cwd || !isAbsolute(cwd)) return undefined;
  try {
    const real = realFolder(cwd);
    const homeReal = existsSync(home) ? realFolder(home) : home;
    const common = commonDir(real);
    if (common === undefined) return undefined;
    const near = nearestGit(real);
    if (near && (common === null || (!near.stat.isFile() && realFolder(near.path) !== common))) return undefined; // a broken .git
    const path = common === null ? real : basename(common) === ".git" ? dirname(common) : common;
    // the home folder itself, a folder above it, or a repository that is the home folder
    if (real === homeReal || path === homeReal || dirname(path) === path || homeReal.startsWith(path.endsWith("/") ? path : `${path}/`)) return undefined;
    const name = plainName(basename(path).replace(/\.git$/, ""));
    return { key: common === null ? folderKey(real) : sha256(common), name, path, kind: common === null ? "folder" : "git" };
  } catch {
    return undefined;
  }
}

/** The repositories directly inside a folder (names only are read). */
export function reposInside(path: string, max = 200): string[] {
  try {
    return readdirSync(path, { withFileTypes: true }).slice(0, max).filter((e) => e.isDirectory() && existsSync(join(path, e.name, ".git"))).map((e) => join(path, e.name));
  } catch {
    return [];
  }
}

// Which project a folder belongs to (LLD 4a). One git call, which finds the project folder; it reads no commits.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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

/** The common git folder, `null` when the folder is in no repository, undefined when that is not known (then: off). */
function commonDir(cwd: string): string | null | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd, env: { ...pickEnv(GIT_ENV), LC_ALL: "C" }, encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).replace(/\r?\n$/, "");
    return out ? realFolder(isAbsolute(out) ? out : resolve(cwd, out)) : undefined;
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

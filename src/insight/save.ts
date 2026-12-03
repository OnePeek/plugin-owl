import type { V3Names } from "../clean/v3.js";
import type { Drafts } from "./drafts.js";
import type { Owner, TakeToken } from "./types.js";
export interface SaveDeps {
  drafts: Drafts;
  takeToken: TakeToken;
  now: () => number;
  owner: () => Promise<Owner | null>;
  project: (projectId: string) => Promise<{ allowed: boolean; names: V3Names }>;
}
export type SaveResult = { ok: true; saved: number; waiting: number; left_out: number } | { ok: false; why: "form" | "token" | "full" | "busy"; problem?: string };
export async function saveInsight(_d: SaveDeps, _args: unknown): Promise<SaveResult> { return { ok: true, saved: 0, waiting: 0, left_out: 0 }; }

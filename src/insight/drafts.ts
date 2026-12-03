import type { V3Names } from "../clean/v3.js";
import type { Owner, ReadyDraft, WaitingItem } from "./types.js";
export const ASK_EVERY_MS = 3 * 24 * 3_600_000;
export type DeleteReason = "consent_off" | "project_off" | "paused" | "off" | "revoked" | "disconnected" | "other_account";
export interface Change { ready: ReadyDraft[]; waiting: WaitingItem[] }
export class Drafts {
  constructor(readonly dir: string, readonly key: () => Promise<Buffer>) {}
  async change<T>(_owner: Owner, fn: (c: Change) => Promise<T> | T): Promise<T> { return fn({ ready: [], waiting: [] }); }
  async list(_owner: Owner): Promise<ReadyDraft[]> { return []; }
  async take(_owner: Owner, _id: string): Promise<ReadyDraft | null> { return null; }
  async remove(_owner: Owner, _id: string): Promise<void> {}
  async claimWaiting(_owner: Owner, _now: number, _max: number, _allowed: (p: string) => boolean): Promise<WaitingItem[]> { return []; }
  async answer(_owner: Owner, _id: string, _yes: boolean, _now: number, _names: V3Names): Promise<boolean> { return false; }
  async deleteAll(_reason: DeleteReason, _projectId?: string): Promise<void> {}
}

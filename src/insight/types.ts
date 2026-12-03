// Shared shapes of the save tool. The one-use token and its ticket belong to src/ask/token.ts; it is handed in, never imported.
export const TOPICS = ["highlight", "skill", "quality", "problem_solving", "ai_skill"] as const;
export type Topic = (typeof TOPICS)[number];
export type Source = "hourly" | "daily" | "past";

/** What Owl's own question was about. `takeToken` gives it once and marks the token used. */
export interface AskTicket {
  projectId: string;
  sessionId: string;
  source: Source;
  periodStart: string;
  periodEnd: string;
  installId: string;
  accountId: string;
  expiresAt: number;
  /** Carried to the record as they are, when the token list gives them. */
  sessionRef?: string;
  consentVersion?: string;
  facts?: Facts;
  /** Names of left-out projects, for the filter. */
  offNames?: string[];
}
/** Counted from Owl's own hook events (contract `SessionFacts`). */
export interface Facts {
  started_at_device: string;
  ended_at_device: string;
  turn_count: number;
  model_id?: string;
}
export type TakeToken = (token: string, now: number) => AskTicket | null;

/** Every draft belongs to one install of one account. */
export interface Owner {
  installId: string;
  accountId: string;
}
export const sameOwner = (a: Owner, b: Owner): boolean => a.installId === b.installId && a.accountId === b.accountId;

export interface Item {
  topic: Topic;
  text: string;
  asked: boolean;
}
interface Asked extends Owner {
  id: string;
  projectId: string;
  sessionId: string;
  source: Source;
  periodStart: string;
  periodEnd: string;
  createdAt: number;
  /** The Yes to the project it was saved under (project/choices.ts). Stays on this computer. */
  yes?: string;
  sessionRef?: string;
  consentVersion?: string;
}
/** Checked and ready for the helper to sign and send. */
export interface ReadyDraft extends Asked {
  items: Item[];
  skills: string[];
  commitIds: string[];
  facts?: Facts;
}
/** An item Claude was not sure about: it stays here until the person says yes. */
export interface WaitingItem extends Asked {
  topic: Topic;
  text: string;
  /** When the person was shown it. */
  shownAt?: number;
}
/** What became of the person's answer. `no` is also a yes the filter refused; `gone`: no such item was shown. */
export type Answered = "sent" | "no" | "full" | "gone";
export interface Settled {
  undrawn: string[];
  last: (show: WaitingItem[]) => boolean;
}

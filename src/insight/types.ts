// Shared shapes of the save tool. The one-use token and its ticket belong to src/ask/token.ts; it is handed in, never imported.
export const TOPICS = ["highlight", "skill", "quality", "problem_solving", "ai_skill"] as const;
export type Topic = (typeof TOPICS)[number];
/** When Owl asked (decision 624). This build asks at session start and hourly; `daily` and `past` are only read from older drafts. */
export type Source = "hourly" | "session_start" | "session_end" | "daily" | "past";
/** Why items were held back: a No in the review box (or a box never answered), or the device filter. */
export type WithheldSource = "review" | "filter";
export type RecordSource = Source | WithheldSource;

/** What Owl's own question was about. `takeToken` gives it once and marks the token used. */
export interface AskTicket {
  projectId: string;
  sessionId: string;
  source: Source;
  periodStart: string;
  periodEnd: string;
  installId: string;
  accountId: string;
  /** Carried to the record as they are, when the token list gives them. */
  sessionRef?: string;
  consentVersion?: string;
  facts?: Facts;
  /** Names of left-out projects, for the filter. */
  offNames?: string[];
  /** v4 hourly: the clock hour the job covers (ISO 8601 UTC); the record builder makes `job_id` and `window` from it. */
  window?: { from: string; to: string };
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
  /** v4 hourly job: the clock hour it covers, from the ticket. */
  window?: { from: string; to: string };
}
/** Checked and ready for the helper to sign and send. */
export interface ReadyDraft extends Asked {
  items: Item[];
  skills: string[];
  commitIds: string[];
  facts?: Facts;
  /** A content-free `withheld` record instead: how many items were held back, and why. `items` is then empty. */
  withheld?: { source: WithheldSource; count: number };
}
/** An item Claude flagged: it waits only for the one review box of its save (decision 621). Unanswered, it counts as No. */
export interface WaitingItem extends Asked {
  topic: Topic;
  text: string;
  /** When the box with it was offered. */
  shownAt?: number;
}
/** What became of the person's answer. `no` is also a yes the filter refused; `gone`: no such item was shown. */
export type Answered = "sent" | "no" | "full" | "gone";
export interface Settled {
  undrawn: string[];
  last: (show: WaitingItem[]) => boolean;
}

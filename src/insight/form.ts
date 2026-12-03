import type { Item, Topic } from "./types.js";
export const CAPS = { items: 12, highlights: 5, others: 8, chars: 600, skills: 12, commits: 50 } as const;
export interface FormItem { topic: Topic; text: string; ask_user: boolean }
export interface Form { token: string; items: FormItem[]; skills: string[]; commit_ids: string[] }
export function readForm(args: unknown): { ok: true; form: Form } | { ok: false; problem: string } { return { ok: true, form: args as Form }; }
export type { Item };

// Shared shapes of the save tool. The one-use token and its ticket belong to src/ask/token.ts; it is handed in, never imported.
export const TOPICS = ["highlight", "skill", "quality", "problem_solving", "ai_skill"];
export const sameOwner = (a, b) => a.installId === b.installId && a.accountId === b.accountId;

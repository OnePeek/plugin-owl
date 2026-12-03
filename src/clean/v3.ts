import type { Names } from "./filter.js";
export type Answer = "content_held" | "injection_screen";
export interface V3Names extends Names { off: string[] }
export const NO_V3_NAMES: V3Names = { learned: [], blocklist: [], off: [] };
export function screenV3(_text: string, _names: V3Names = NO_V3_NAMES): Answer | null { return null; }

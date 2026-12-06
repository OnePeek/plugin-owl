// The insights schema given to the background run (`--json-schema`); covered by rules_sha256 (contract RecordV4).
import { CAPS, SKILL_PATTERN } from "../insight/form.js";
import { TOPICS } from "../insight/types.js";
export const INSIGHTS_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["items", "author_unknown"],
    properties: {
        items: {
            type: "array",
            maxItems: CAPS.items,
            items: {
                type: "object",
                additionalProperties: false,
                required: ["topic", "text", "ask_user"],
                properties: { topic: { type: "string", enum: [...TOPICS] }, text: { type: "string", minLength: 1, maxLength: CAPS.chars }, ask_user: { type: "boolean" } },
            },
        },
        /** True when Claude could not tell which commits are the person's (LLD 4e); never leaves the laptop. */
        author_unknown: { type: "boolean" },
        skills: { type: "array", maxItems: CAPS.skills, items: { type: "string", pattern: SKILL_PATTERN } },
        /** Private names Claude came across and left out (LLD 4e "Private names"); the filter uses them once, they never leave the laptop. */
        private_names: { type: "array", maxItems: CAPS.names, items: { type: "string", minLength: 2, maxLength: CAPS.nameChars } },
    },
};

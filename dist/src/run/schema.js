// The insights schema given to the background run (`--json-schema`); covered by rules_sha256 (contract RecordV4).
import { CAPS, SKILL_PATTERN } from "../insight/form.js";
import { TOPICS } from "../insight/types.js";
export const INSIGHTS_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["items"],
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
        skills: { type: "array", maxItems: CAPS.skills, items: { type: "string", pattern: SKILL_PATTERN } },
    },
};

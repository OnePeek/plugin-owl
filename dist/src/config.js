import { readFileSync } from "node:fs";
const DEFAULT = { env: "prod", apiBase: "https://api.onepeek.com", webBase: "https://api.onepeek.com", pluginVersion: "0.3.0" };
export function buildInfo() {
    try {
        const j = JSON.parse(readFileSync(new URL("../build-info.json", import.meta.url), "utf8"));
        return { env: j.env ?? DEFAULT.env, apiBase: j.apiBase ?? DEFAULT.apiBase, webBase: j.webBase ?? j.apiBase ?? DEFAULT.webBase, pluginVersion: j.pluginVersion ?? DEFAULT.pluginVersion };
    }
    catch {
        return DEFAULT;
    }
}

# plugin-owl

OnePeek Owl (`onepeek-owl-preprod`), the OnePeek plugin for Claude Code. It connects your device to your OnePeek account. It reads no chat and no commits, and it does no scoring. Version 0.2.0 collects nothing: the older log reading and summaries are gone, and on its first run it deletes the unsent data that 0.1.0 left on your computer. It is open source so anyone can audit what it sends.

- **Install (Claude Code):** paste `/plugin install onepeek-owl-preprod --marketplace OnePeek/plugin-owl`, confirm, and send any message (not published yet: that is a release step). Owl opens your browser once, where you sign in. Type `/onepeek-owl-preprod:connect` to retry, `/onepeek-owl-preprod:reset` for a fresh connection. You need Node.js 22 or newer.
- **Remove:** type `/onepeek-owl-preprod:disconnect` first (it signs out and deletes Owl's local data and keys), then `/plugin uninstall onepeek-owl-preprod@onepeek-preprod`.
- **From a checkout:** `npm ci && node scripts/assemble.mjs --env <local|preprod|prod> --out <new folder>`, then `claude --plugin-dir <that folder>`. `--env local` talks to `http://localhost:20080` (or `ONEPEEK_LOCAL_API_BASE`). Each release branch (`plugin-local`, `plugin-preprod`, `plugin-prod`) holds exactly such a folder.
- **Controls (exactly these):** `/onepeek-owl-preprod:connect`, `/onepeek-owl-preprod:reset`, `/onepeek-owl-preprod:status`, `/onepeek-owl-preprod:projects`, `/onepeek-owl-preprod:pause`, `/onepeek-owl-preprod:resume`, `/onepeek-owl-preprod:off` (the last three take one optional word, `here`, for this project only), `/onepeek-owl-preprod:disconnect`. Only the person starts connect, reset, projects and disconnect, by typing them. Nothing accepts text or numbers from you. Ask Claude "is OnePeek connected?": it calls Owl's read-only `owl_status` tool. `DO_NOT_TRACK=1`, `ONEPEEK_WORKLOG=off` or the file `~/.onepeek/worklog-preprod/off` turn everything off.
- **Built from:** `onepeek-docs` LLD `architecture/lld/clients/worklog-plugin.md` (rules AIP-A to AIP-I) and the wire contract `contracts/openapi/ai-plugin.yaml`.
- **Visibility:** Public, Apache-2.0 (open source for audit; the OnePeek name and logo are trademarks, see NOTICE)
- **Rules:** see `AGENTS.md`, `docs/guidelines.md` and the OnePeek engineering standards (https://github.com/OnePeek/onepeek-docs/blob/main/standards/engineering-standards.md).

## Checks

`npm ci && npm run check` runs typecheck, lint (network only in `src/send/`, no-evasion, no scoring words), and the tests including the privacy and injection suites and the hook latency test. `npm run check:version` fails when a shipped file changed and the version did not rise.

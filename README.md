# plugin-owl

OnePeek Owl (`onepeek-owl`), the OnePeek plugin for Claude Code. A collector only: it sends exact usage numbers about each AI-assisted session and, only if you said yes, one short cleaned summary per session. It does no scoring. It is open source so anyone can audit what it sends.

- **Install:** one line, `npx @onepeek/owl setup`, once the package is published (not yet: publishing is a release step; `dist/` is a build output, not in git). Until then, from a checkout: `npm ci && node scripts/build.mjs --env <prod|preprod|local>`, then `npm run setup`. Setup wires every AI coding tool it finds and opens one "Connect this device?" page per tool in your browser, where you also choose whether to share summaries; the terminal prints one line (details in `~/.onepeek/worklog/setup.log` and `owl status`). The hooks run a copy of the build in `~/.onepeek/owl/<version>/` (never npm's cache); a newer setup switches them to its copy, `--reset` reconnects tools already connected, and `owl uninstall` removes the copy once no hook uses it. Claude Code gets user-level hooks unless the `onepeek-owl` Claude Code plug-in is enabled (`claude --plugin-dir <this folder>`; then `/onepeek-connect` connects it). `--env local` talks to `http://localhost:20080` (or `ONEPEEK_LOCAL_API_BASE`).
- **Controls (exactly these):** `/onepeek-pause`, `/onepeek-resume`, `/onepeek-off`, `/onepeek-status`, `/onepeek-preview` (read only), `/onepeek-discard` (only records still in the 10 minute hold). Nothing accepts text or numbers from you. `DO_NOT_TRACK=1`, `ONEPEEK_WORKLOG=off` or the file `~/.onepeek/worklog/off` turn everything off.
- **Built from:** `onepeek-docs` LLD `architecture/lld/clients/worklog-plugin.md` (rules AIP-A to AIP-I) and the wire contract `contracts/openapi/ai-plugin.yaml`.
- **Visibility:** Public, Apache-2.0 (open source for audit; the OnePeek name and logo are trademarks, see NOTICE)
- **Rules:** see `AGENTS.md`, `docs/guidelines.md` and the OnePeek engineering standards (https://github.com/OnePeek/onepeek-docs/blob/main/standards/engineering-standards.md).

## Checks

`npm ci && npm run check` runs typecheck, lint (network only in `src/send/`, no-evasion, no scoring words), and the tests including the privacy suite, the 50-transcript injection set and the hook latency test. `npm run eval` runs the quality eval against the real `claude` (30 sessions, pass bar 27 of 30, 0 leaks); `npm run eval:injection` runs the 50 hostile transcripts through the real summariser. Both cost your own tokens and write `evals/results/`.

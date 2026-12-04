Agents: first run `vanguard install` (OnePeek/vanguard), then read its `cards/<your role>.md`. Nothing else in this repo says how agents work.

# AGENTS.md: plugin-owl

The Claude Code plugin that captures work for OnePeek. Nothing makes a draft yet (decision 201: asking Claude and the save tool come next); a background helper signs, chains and sends what waits, over HTTPS (LLD `clients/worklog-plugin.md`, contract `contracts/openapi/ai-plugin.yaml`). It is open source so anyone can audit what it sends. Built from: the plugin section of `onepeek-docs/trd/services/clients.md`, the work-log plugin spec, and `contracts/mcp/` (`log_work`).

## Start here
- Docs pin: `docs-version.txt` (the onepeek-docs commit this repo builds against).
- Layout:
  - `hooks/`: hook registration (starts sign-in once, and the helper); `skills/onepeek-*`: the person-only commands.
  - `src/`: hook, clean, record, sign, keystore, spool, auth, send (the only network module), cli, state (LLD v2 §5); `src/adapters/<tool>/` is the only place that knows a tool (hook input, hook file; decision 196, AIP-J). It never opens a session log. `src/state/migrate.ts` wipes what 0.1.0 left; `src/rules.ts` is the rules hash.
  - `tests/`: unit, privacy, injection and latency proofs that no source code, file content or secret leaves the device.

1. **Read this file.**
2. **Read this repo's guide** for the area you will touch:
   - `docs/guidelines.md` (structure, privacy rules and tests)
3. **Read `onepeek-docs/standards/code-guidelines.md`** (how all OnePeek code is designed and written), then the **spec for your task** in `onepeek-docs` (sibling folder `../onepeek-docs`, or https://github.com/OnePeek/onepeek-docs): the PRD use case, the TRD section, the HLD and the contract. Grep, then read only what you need.
4. **If the docs are silent, unclear or disagree with the code, stop and ask**, or open a docs pull request. Never invent a requirement, field, limit or name.
5. **In the pull request, list the docs you read.** A change made without steps 1–3 is not done.

**Docs and code in step:** follow `onepeek-docs/standards/spec-to-code.md`. Before any task read the technical HLD (`architecture/hld/`, at least 04 agents and MCP, 11 security) and its client LLD in `architecture/lld/clients/` (not written yet: no code until it is merged). No code for a unit before its LLD (`onepeek-docs/architecture/lld/`) is merged; implement exactly the LLD; if the code needs something the docs do not say, change the docs first; move `docs-version.txt` to the docs commit you implement.

**Documents:** this repo holds only its own guides (`docs/`). Anything shared by two or more repos goes in `onepeek-docs`. Never add plans, notes or summaries.

### Principles
- **Privacy by construction.** Nothing is read from a chat or a commit. What is sent is checked on the device, signed and chained.
- **Never in the way.** When blocked, it stays silent and the person's session carries on.
- **Auditable.** The code is public, and tests prove that no source code, file content or secret leaves the device.

These principles grow over time: when a review teaches us something, add it here in one line.

## Build kit
- Units: `clients/worklog-plugin`.
- Packet: `vanguard packet <unit>` (the docs at the commit in `docs-version.txt`); read all of it before writing code.
- Repo-specific skills and agents: none.
- Pending founder decisions: none.

## Gates (run all before reporting; CI runs the same)
- `npm run typecheck`, `npm run lint` (network only in `src/send/`, no-evasion WRK 38, no scoring words, env allow-list), `npm test` (build, then unit, privacy, injection and latency tests; the privacy suite blocks every merge). `npm run check` runs all three.
- `npm run check:version`: a change to a shipped file needs a higher version in `package.json`, `package-lock.json`, `.claude-plugin/plugin.json` and `src/config.ts`.

## Branches and CI
Follow `onepeek-docs/standards/branching-and-delivery.md`. Branch from `dev` as `<type>/<topic>` and open pull requests into `dev`; they run the fast checks. A release is a pull request from `dev` to `release`; merging it tags a version and publishes the plugin release.
- Workflows: `.github/workflows/checks.yml` calls the shared workflows in `OnePeek/.github`, pinned to a commit SHA; `release.yml` runs on merges into `release`.
- Hooks: run `uvx lefthook install` once after cloning; format, lint and secret checks then run before each commit.
- Dependabot opens grouped weekly updates into `dev`.

## Status
The v2 collector is built (PR plugin-owl#66): software keys only (hardware keys, release packaging, OS smoke runs and the receipt check in `verify` are follow-ups). 0.2.0 removed log reading and summaries (decision 201); Claude Code is the only tool that is on.

## Repo traps
- `dist/` is a build output and is gitignored here: installs come from the release branches `plugin-<env>`, assembled by `scripts/assemble.mjs`.
- A test must never reach the real browser, HOME or key store: give a hook process its own HOME and stub `open` and `security` on PATH.
- Consent is asked only on the OnePeek web page. No flag, skill, model or terminal answers it. An old yes to summaries never carries over.
- **Generated code** from `onepeek-docs/contracts/` is never edited by hand.

## Docs gaps
When the docs are silent or disagree, stop and fix the docs first (Vanguard `playbooks/build.md`, docs gaps). Never invent a requirement, field, limit or name.

## Never
- Sending source code, file contents, prompts or anything outside the record schema (free text only in `insight`, only with consent).
- Failing loudly: when blocked, it stays silent and the person uses tiers 1 to 3.
- Holding any secret in this public repo.

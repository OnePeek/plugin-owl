# Coding guide: plugin-owl (v2)

How code in this repo is structured and written. It applies `onepeek-docs/standards/code-guidelines.md` to the Claude Code plugin. The spec is the LLD `onepeek-docs/architecture/lld/clients/worklog-plugin.md` and the contract `contracts/openapi/ai-plugin.yaml`. This repo is **public**: everything here can be read by anyone.

## 1. What the plugin does (and never does)
- Hooks start sign-in once when the tool is not connected (AIP-C3; prompt text is dropped, AIP-C4) and start the background helper. They write nothing else. The helper signs, chains and sends what waits. Nothing makes a draft yet: asking Claude and the save tool come next (decision 201).
- It never opens a session log and never reads commits.
- It never sends source code, diffs, commands, prompts, raw replies, secrets, paths, repository or host names, emails or names. Free text exists in exactly one place: `insight`.
- No command, skill or hook accepts content from the person. The controls are ON, OFF, PAUSE and RESUME, global or per project.
- It never gets in the way: every failure is silent to the session, and a hook always exits 0.

## 2. Folders
```
.claude-plugin/plugin.json   manifest; marketplace.json lists the plug-in (hooks auto-discovered; .mcp.json starts the local MCP server: save_insight, review_waiting, owl_status)
hooks/hooks.json             SessionStart, UserPromptSubmit, Stop, PreCompact, SessionEnd -> dist/src/hook/enqueue.js
skills/<verb>/SKILL.md       the person-only commands /onepeek-owl:<verb> (disable-model-invocation); words in src/words/
src/hook  src/adapters  src/clean  src/record  src/sign  src/keystore  src/spool  src/auth  src/send  src/cli  src/state
tests/    unit, privacy, injection, latency
scripts/  build.mjs (tsc + build-info), lint.mjs (CI rules), assemble.mjs (the plug-in folder a release branch holds),
          check-version.mjs (CI: the version must rise), rules-hash.mjs (prints the rules hash of src/rules.ts)
```
- `send/` is the ONLY module that imports a network API (lint rule). `contract.ts` there holds every path and reason code.
- `record/` builds records by allow-list from named fields; `schema.ts` validates and refuses unknown fields.
- `clean/` holds the text rules (same rules as the server), gitleaks-style secret shapes and the taint check.

## 3. Rules
- Node standard library only; no runtime dependency. Dev dependencies are pinned and at least 7 days old.
- The only environment variables read are those the LLD names plus the system ones the lint allow-list lists.
- No telemetry, no other network call, no fallback host, no reading of managed settings, MDM, firewall or proxy configuration.
- Secrets are never written to this repo; test secrets are assembled at run time (`tests/helpers/canary.ts`).
- A change to anything in `RULES_INPUTS` (`src/rules.ts`) changes the rules hash, which every record carries: the server allow-list must learn it before a release.
- A change to a shipped file needs a higher version (`npm run check:version`).
- Before sign-in the only file written is the `asked` marker; a typed status, pause, resume, on, off or verify makes no key and no file, and says so.

## 4. Tests
- Privacy and injection tests gate every merge: hostile fixtures must never put a planted secret on the wire in any encoding.
- Each rule id (AIP-*) in the LLD names a test; keep the names.

## 5. Accepted limits (stated, not hidden)
- Consent: the terminal asks nothing and never reads stdin. Any answer is given on the OnePeek web page, where the person is signed in.
- The cleaner catches shaped secrets and anything the session itself held (taint); an unshaped secret the model invents
  without it ever appearing in the session cannot be recognised. People, company, product and project names are caught when learned
  (folder names), blocklisted, declared by Claude with the answer (`private_names`, used once,
  never stored or sent) or capitalised and not a public technology (`src/clean/proper.ts`, list in `src/clean/tech.ts`). A
  lower-case name nobody declared still passes. A generic tool file name such as Dockerfile is allowed.
- Key store: macOS keychain, Linux Secret Service (user-only file only when none answers at first use), Windows DPAPI.
  Once a store is chosen, or a vault or spool exists, a failed read stops with "key store unavailable": no new key.

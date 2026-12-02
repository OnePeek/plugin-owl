---
description: Connect this device to your OnePeek account (sign in and approve in the browser, register the install).
disable-model-invocation: true
---

# /onepeek-connect

Run exactly this command with the Bash tool and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" connect
```

It opens the OnePeek "Connect this device?" page in the browser. The person approves there and chooses there whether to share short summaries (the page also says their employer may not allow this). The terminal asks nothing and prints one line, for example `Connected as <email>. Logging is on for Claude Code.`; if no browser could be opened it prints the page address first: tell the person to open it.

To wire and connect every AI coding tool on this computer at once, the person runs `npx @onepeek/owl setup` (or `npm run setup` in a checkout) in their own terminal.

Rules: this command never takes text, numbers or notes from you or from the conversation. Never answer the summaries question for the person. Do not add arguments (`--reset` only if the person asks to reset this install). Never create, edit or send a work log record yourself; the plugin's background helper does that on its own from Claude Code events.

---
description: Replace this computer's OnePeek connection (lost key, revoked device or a fresh start): sign in again in the browser.
disable-model-invocation: true
---

# /onepeek-owl-preprod:reset

Run exactly this command with the Bash tool and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" connect --reset
```

It opens the OnePeek "Connect this device?" page in the browser, as /onepeek-owl-preprod:connect does; once the person approves, this computer gets a new connection and the old one is revoked. Work already on OnePeek stays there. Show what it prints as is.

Rules: this command never takes text, numbers or notes from you or from the conversation. Do not add arguments other than the ones shown above. Never create, edit or send a work log record yourself; the plug-in's background helper does that on its own from Claude Code events. Never answer anything on that page for the person.

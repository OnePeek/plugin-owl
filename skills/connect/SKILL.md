---
description: Connect this computer's Claude Code to your OnePeek account (sign in and approve in the browser).
disable-model-invocation: true
---

# /onepeek-owl-preprod:connect

Run exactly this command with the Bash tool and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" connect
```

It opens the OnePeek "Connect this device?" page in the browser. The person approves there. The terminal asks nothing and prints what happened, for example `OnePeek Owl is connected to <email>. Next: ...`; if no browser could be opened it prints the page address first: tell the person to open it. If another connect is already waiting, it opens no second page: it prints that page's address, waits, and then says how that one ended. If this computer is already connected, it says so and names /onepeek-owl-preprod:reset. Show what it prints as is. If it says the helper is busy, wait a moment and run it again.

Rules: this command never takes text, numbers or notes from you or from the conversation. Do not add arguments other than the ones shown above. Never create, edit or send a work log record yourself; the plug-in's background helper does that on its own from Claude Code events. Never answer anything on that page for the person.

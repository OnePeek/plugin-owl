---
description: Disconnect this computer from OnePeek and delete Owl's local data and keys. Type it before /plugin uninstall onepeek-owl-preprod@onepeek-preprod.
disable-model-invocation: true
---

# /onepeek-owl-preprod:disconnect

Run exactly this command with the Bash tool and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" uninstall
```

It revokes this device's sign-in, deletes Owl's data and keys on this computer, and removes old Owl hook entries in every tool. Show what it prints as is; it names the command that removes the plug-in.

Rules: this command never takes text, numbers or notes from you or from the conversation. Do not add arguments other than the ones shown above. Never create, edit or send a work log record yourself; the plug-in's background helper does that on its own from Claude Code events.

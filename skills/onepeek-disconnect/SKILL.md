---
description: Disconnect this device from OnePeek and delete Owl's local data and keys. Run it before /plugin uninstall.
disable-model-invocation: true
---

# /onepeek-disconnect

Run exactly this command with the Bash tool and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" uninstall
```

It revokes the sign-in, deletes Owl's data and keys on this computer, and removes old Owl hook entries in every tool. Then tell the person they can run `/plugin uninstall onepeek-owl`, and that the device itself is revoked on the OnePeek web app.

Rules: this command never takes text, numbers or notes from you or from the conversation. Do not add arguments. Never create, edit or send a work log record yourself; the plugin's background helper does that on its own from Claude Code events.

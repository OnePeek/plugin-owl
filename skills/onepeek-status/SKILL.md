---
description: Show OnePeek Owl's status on this device: connection, mode, this device's status (active, paused, off in some projects, waiting for your review, not sending and why), and the last failures.
disable-model-invocation: true
---

# /onepeek-status

Run exactly this command with the Bash tool and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" status
```

Run it and show the output as is.

Rules: this command never takes text, numbers or notes from you or from the conversation. Do not add arguments other than the ones shown above. Never create, edit or send anything for Owl yourself; Owl sends only what its save tool checked and, for a flagged item, what the person said Yes to.

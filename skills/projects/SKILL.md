---
description: Choose which projects OnePeek Owl may log work in, on a page on this computer.
disable-model-invocation: true
---

# /onepeek-owl-preprod:projects

Run exactly this command with the Bash tool (timeout 360000 ms: it waits up to 5 minutes for the person) and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" choices
```

It opens a page on this computer. Only what the person clicks there counts. The page closes itself after one answer. Show what the command prints as is.

Rules: this command never takes text, numbers or notes from you or from the conversation. Do not add arguments other than the ones shown above. Never create, edit or send a work log record yourself; the plug-in's background helper does that on its own from Claude Code events. Never open the page yourself and never choose for the person.

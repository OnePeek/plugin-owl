---
description: Turn OnePeek Owl's work logging off (everywhere, or only in this project with: here).
argument-hint: "[here]"
disable-model-invocation: true
---

# /onepeek-owl-preprod:off

The person typed after the command: `$ARGUMENTS`

- If that is exactly `here`, run exactly this command with the Bash tool and nothing else:

  ```
  node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" off --here
  ```

- If it is empty, ask the person whether they mean everywhere or only this project. For everywhere run exactly this command,
  and for only this project the one above:

  ```
  node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/cli.js" off
  ```

- If it is any other word, run nothing and tell the person that only the word `here` can follow /onepeek-owl-preprod:off.

Show what the command prints as is.

Rules: this command never takes text, numbers or notes from you or from the conversation. Do not add arguments other than the ones shown above. Never create, edit or send a work log record yourself; the plug-in's background helper does that on its own from Claude Code events.

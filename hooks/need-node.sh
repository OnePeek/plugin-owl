#!/bin/sh
# Runs only when Node is not found: says so once, records nothing, and never stops the session.
[ "$DO_NOT_TRACK" = "1" ] || [ "$ONEPEEK_WORKLOG" = "off" ] || [ "$ONEPEEK_WORKLOG_INTERNAL" = "1" ] && exit 0
[ -e "$HOME/.onepeek/worklog-preprod/off" ] && exit 0
mkdir -p "$HOME/.onepeek/worklog-preprod" 2>/dev/null
mkdir "$HOME/.onepeek/worklog-preprod/no-node" 2>/dev/null || exit 0
echo '{"systemMessage":"OnePeek Owl needs Node.js 22 or newer, which was not found, so it is not running. Install Node.js and restart Claude Code."}'
exit 0

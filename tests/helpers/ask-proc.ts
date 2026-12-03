// One of many parallel hooks: waits for the go file, asks once, prints "asked" or nothing.
import { existsSync } from "node:fs";
import { onAsk } from "../../src/hook/ask.js";
import { pathsFor } from "../../src/paths.js";

const [root, sid, cwd, go, event, now] = process.argv.slice(2) as [string, string, string, string, string, string];
while (!existsSync(go)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
const out = onAsk({ hook_event_name: event, session_id: sid, cwd, stop_hook_active: false }, pathsFor(root), true, Number(now));
if (out?.hookSpecificOutput || out?.decision === "block") process.stdout.write("asked");

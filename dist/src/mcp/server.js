import { buildInfo } from "../config.js";
import { INSTRUCTIONS, TOOL } from "./tool.js";
export const MAX_LINE = 256 * 1024;
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
/** A bare handler is the save tool alone. */
const toolsOf = (t) => (typeof t === "function" ? [{ def: TOOL, call: t }] : t);
class RpcError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
const object = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v) => (typeof v === "string" && v.length <= 200) || Number.isSafeInteger(v);
/** Reads until the input ends. One message at a time, so a flood waits in the pipe and not in memory. */
export async function serve(input, output, tools) {
    const call = toolsOf(tools);
    const send = async (m) => {
        if (!m || output.destroyed)
            return;
        if (!output.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"))
            await new Promise((ok) => { for (const e of ["drain", "close", "error"])
                output.once(e, () => ok()); });
    };
    let parts = [];
    let size = 0;
    const end = async () => {
        const line = size > MAX_LINE ? null : Buffer.concat(parts);
        parts = [];
        size = 0;
        await send(line === null ? { id: null, error: { code: -32600, message: "Message too large" } } : await answer(line, call));
    };
    for await (const chunk of input) {
        const b = chunk;
        let from = 0;
        for (;;) {
            const nl = b.indexOf(10, from);
            const piece = b.subarray(from, nl < 0 ? b.length : nl);
            size += piece.length;
            if (size <= MAX_LINE)
                parts.push(piece);
            else
                parts = [];
            if (nl < 0)
                break;
            await end();
            from = nl + 1;
        }
    }
    if (size > 0)
        await end();
}
async function answer(line, call) {
    let m;
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(line);
        if (text.trim() === "")
            return null;
        m = JSON.parse(text);
    }
    catch {
        return { id: null, error: { code: -32700, message: "Parse error" } };
    }
    const id = object(m) && isId(m["id"]) ? m["id"] : null;
    if (!object(m) || m["jsonrpc"] !== "2.0" || ("id" in m && id === null))
        return { id, error: { code: -32600, message: "Invalid request" } };
    if (!("method" in m) && id !== null && ("result" in m || "error" in m))
        return null; // an answer: we ask nothing
    if (typeof m["method"] !== "string")
        return { id, error: { code: -32600, message: "Invalid request" } };
    if (id === null)
        return null; // a notice
    try {
        return { id, result: await handle(m["method"], m["params"], call) };
    }
    catch (e) {
        return { id, error: e instanceof RpcError ? { code: e.code, message: e.message } : { code: -32603, message: "Internal error" } };
    }
}
async function handle(method, params, tools) {
    if (method === "initialize") {
        const want = object(params) ? params["protocolVersion"] : undefined;
        return { protocolVersion: VERSIONS.find((v) => v === want) ?? VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "onepeek-owl", version: buildInfo().pluginVersion }, instructions: INSTRUCTIONS };
    }
    if (method === "ping")
        return {};
    if (method === "tools/list")
        return { tools: tools.map((t) => t.def) };
    if (method !== "tools/call")
        throw new RpcError(-32601, "Method not found");
    const tool = object(params) ? tools.find((t) => t.def.name === params["name"]) : undefined;
    if (!object(params) || !tool || !object(params["arguments"]))
        throw new RpcError(-32602, "Invalid params");
    let r;
    try {
        r = await tool.call(params["arguments"]);
    }
    catch {
        r = { text: "Nothing was saved: Owl cannot take an answer right now. Do not try again.", isError: true };
    }
    return { content: [{ type: "text", text: r.text }], isError: r.isError };
}

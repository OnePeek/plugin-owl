// A small local MCP server over stdio (JSON-RPC 2.0, one message a line): our own code, no dependency, no network. Input is
// untrusted: a bad line gets a fixed error, a huge one is dropped while it arrives, and no reply repeats any input.
import type { Readable, Writable } from "node:stream";
import { buildInfo } from "../config.js";
import { INSTRUCTIONS, TOOL } from "./tool.js";

export const MAX_LINE = 256 * 1024;
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export type Call = (args: unknown) => Promise<{ text: string; isError: boolean }>;
/** One tool: its declaration and its handler. */
export interface Tool {
  def: { readonly name: string };
  call: Call;
}
/** A bare handler is the save tool alone. */
const toolsOf = (t: Call | readonly Tool[]): readonly Tool[] => (typeof t === "function" ? [{ def: TOOL, call: t }] : t);
type Id = string | number;

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is Id => (typeof v === "string" && v.length <= 200) || Number.isSafeInteger(v);

/** Reads until the input ends. One message at a time, so a flood waits in the pipe and not in memory. */
export async function serve(input: Readable, output: Writable, tools: Call | readonly Tool[]): Promise<void> {
  const call = toolsOf(tools);
  const send = async (m: Record<string, unknown> | null): Promise<void> => {
    if (!m || output.destroyed) return;
    if (!output.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n")) await new Promise<void>((ok) => { for (const e of ["drain", "close", "error"]) output.once(e, () => ok()); });
  };
  let parts: Buffer[] = [];
  let size = 0;
  const end = async (): Promise<void> => {
    const line = size > MAX_LINE ? null : Buffer.concat(parts);
    parts = [];
    size = 0;
    await send(line === null ? { id: null, error: { code: -32600, message: "Message too large" } } : await answer(line, call));
  };
  for await (const chunk of input) {
    const b = chunk as Buffer;
    let from = 0;
    for (;;) {
      const nl = b.indexOf(10, from);
      const piece = b.subarray(from, nl < 0 ? b.length : nl);
      size += piece.length;
      if (size <= MAX_LINE) parts.push(piece);
      else parts = [];
      if (nl < 0) break;
      await end();
      from = nl + 1;
    }
  }
  if (size > 0) await end();
}

async function answer(line: Buffer, call: readonly Tool[]): Promise<Record<string, unknown> | null> {
  let m: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(line);
    if (text.trim() === "") return null;
    m = JSON.parse(text);
  } catch {
    return { id: null, error: { code: -32700, message: "Parse error" } };
  }
  const id = object(m) && isId(m["id"]) ? m["id"] : null;
  if (!object(m) || m["jsonrpc"] !== "2.0" || ("id" in m && id === null)) return { id, error: { code: -32600, message: "Invalid request" } };
  if (!("method" in m) && id !== null && ("result" in m || "error" in m)) return null; // an answer: we ask nothing
  if (typeof m["method"] !== "string") return { id, error: { code: -32600, message: "Invalid request" } };
  if (id === null) return null; // a notice
  try {
    return { id, result: await handle(m["method"], m["params"], call) };
  } catch (e) {
    return { id, error: e instanceof RpcError ? { code: e.code, message: e.message } : { code: -32603, message: "Internal error" } };
  }
}

async function handle(method: string, params: unknown, tools: readonly Tool[]): Promise<unknown> {
  if (method === "initialize") {
    const want = object(params) ? params["protocolVersion"] : undefined;
    return { protocolVersion: VERSIONS.find((v) => v === want) ?? VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "onepeek-owl", version: buildInfo().pluginVersion }, instructions: INSTRUCTIONS };
  }
  if (method === "ping") return {};
  if (method === "tools/list") return { tools: tools.map((t) => t.def) };
  if (method !== "tools/call") throw new RpcError(-32601, "Method not found");
  const tool = object(params) ? tools.find((t) => t.def.name === params["name"]) : undefined;
  if (!object(params) || !tool || !object(params["arguments"])) throw new RpcError(-32602, "Invalid params");
  let r: { text: string; isError: boolean };
  try {
    r = await tool.call(params["arguments"]);
  } catch {
    r = { text: "Nothing was saved: Owl cannot take an answer right now. Do not try again.", isError: true };
  }
  return { content: [{ type: "text", text: r.text }], isError: r.isError };
}

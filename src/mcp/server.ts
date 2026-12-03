import type { Readable, Writable } from "node:stream";
export const MAX_LINE = 256 * 1024;
export async function serve(_in: Readable, _out: Writable, _call: (args: unknown) => Promise<{ text: string; isError: boolean }>): Promise<void> {}

// The three hook-file shapes the shipped tools use (decision 196, AIP-J6), as pure JSON edits. Each adds OnePeek Owl's
// entries for one command and removes exactly the entries that run that command: a person's own hooks are never touched.
// Only the adapters name which tool uses which shape and which events.

export type Json = Record<string, unknown>;

/** The hook command in the two forms a tool may want: a POSIX shell line and a PowerShell line. */
export interface HookCommand {
  sh: string;
  ps: string;
}

/** One tool's user-level hook file, as the installer edits it. */
export interface HookFile {
  /** The file, under the tool's home. */
  path(toolHome: string): string;
  /** True when the tool looks installed on this device (its own folder exists). */
  installed(toolHome: string): boolean;
  /** The document with OnePeek Owl's entries for `cmd` added; every other entry kept as it was. */
  add(doc: Json, cmd: HookCommand): Json;
  /** The document with exactly the entries that run `cmd` removed. */
  remove(doc: Json, cmd: HookCommand): Json;
  /** True when the document holds no hook entry at all (so a file the installer created may be deleted). */
  empty(doc: Json): boolean;
  /** True when the tool's own OnePeek Owl plug-in is enabled: its hooks come from there, so none are written (no double counting). */
  ownPlugin?(toolHome: string): boolean;
  /** What the person does so the tool runs new hooks, when the tool asks for it. */
  trustHint?: string;
}

const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const runs = (h: unknown, cmd: HookCommand): boolean => {
  const o = obj(h);
  return o["command"] === cmd.sh || o["command"] === cmd.ps || o["bash"] === cmd.sh || o["powershell"] === cmd.ps;
};

/** One matcher group of an event: its optional matcher and the timeout of each of its handlers. */
export interface HookGroup {
  matcher?: string;
  timeouts: readonly number[];
}

/**
 * `{hooks: {<Event>: [{matcher?, hooks: [{type: "command", command, timeout}]}]}}`: matcher groups per event (Codex, Claude
 * Code). A number is one group without a matcher; a function is read only when entries are added. A group
 * left with no handler is dropped; an event left with no group is dropped.
 */
export function matcherGroups(events: Readonly<Record<string, number | readonly HookGroup[]>> | (() => Readonly<Record<string, readonly HookGroup[]>>)): Pick<HookFile, "add" | "remove" | "empty"> {
  const remove = (doc: Json, cmd: HookCommand): Json => {
    const hooks = { ...obj(doc["hooks"]) };
    for (const ev of Object.keys(hooks)) {
      if (!Array.isArray(hooks[ev])) continue;
      const groups = arr(hooks[ev]).flatMap((g) => {
        const handlers = arr(obj(g)["hooks"]);
        const kept = handlers.filter((h) => !runs(h, cmd));
        if (kept.length === handlers.length) return [g];
        return kept.length === 0 ? [] : [{ ...obj(g), hooks: kept }];
      });
      if (groups.length === 0) delete hooks[ev];
      else hooks[ev] = groups;
    }
    return { ...doc, hooks };
  };
  return {
    remove,
    add(doc, cmd) {
      const out = remove(doc, cmd);
      const hooks = obj(out["hooks"]);
      for (const [ev, spec] of Object.entries(typeof events === "function" ? events() : events)) {
        const groups = typeof spec === "number" ? [{ timeouts: [spec] }] : spec;
        hooks[ev] = [...arr(hooks[ev]), ...groups.map((g) => ({ ...(g.matcher === undefined ? {} : { matcher: g.matcher }), hooks: g.timeouts.map((timeout) => ({ type: "command", command: cmd.sh, timeout })) }))];
      }
      return { ...out, hooks };
    },
    empty: (doc) => Object.values(obj(doc["hooks"])).every((v) => arr(v).length === 0) && Object.keys(doc).every((k) => k === "hooks"),
  };
}

/**
 * `{version: 1, hooks: {<event>: [<handler>]}}`: a flat list of handlers per event (Cursor, GitHub Copilot CLI). `handler`
 * builds one entry for the command.
 */
export function flatLists(events: readonly string[], handler: (cmd: HookCommand) => Json): Pick<HookFile, "add" | "remove" | "empty"> {
  const remove = (doc: Json, cmd: HookCommand): Json => {
    const hooks = { ...obj(doc["hooks"]) };
    for (const ev of Object.keys(hooks)) {
      if (!Array.isArray(hooks[ev])) continue;
      const kept = arr(hooks[ev]).filter((h) => !runs(h, cmd));
      if (kept.length === 0) delete hooks[ev];
      else hooks[ev] = kept;
    }
    return { ...doc, hooks };
  };
  return {
    remove,
    add(doc, cmd) {
      const out = remove(doc, cmd);
      const hooks = obj(out["hooks"]);
      for (const ev of events) hooks[ev] = [...arr(hooks[ev]), handler(cmd)];
      return { version: typeof out["version"] === "number" ? out["version"] : 1, ...out, hooks };
    },
    empty: (doc) => Object.values(obj(doc["hooks"])).every((v) => arr(v).length === 0) && Object.keys(doc).every((k) => k === "hooks" || k === "version"),
  };
}

/** `{<name>: {<Event>: [{type: "command", command, timeout}]}}`: one named hook group, OnePeek Owl's own (Antigravity). */
export function namedGroup(name: string, events: Readonly<Record<string, number>>): Pick<HookFile, "add" | "remove" | "empty"> {
  const ours = (doc: Json, cmd: HookCommand): boolean => Object.values(obj(doc[name])).some((v) => arr(v).some((h) => runs(h, cmd)));
  return {
    remove(doc, cmd) {
      if (!ours(doc, cmd)) return { ...doc };
      const { [name]: _gone, ...rest } = doc;
      return rest;
    },
    add(doc, cmd) {
      const group: Json = {};
      for (const [ev, timeout] of Object.entries(events)) group[ev] = [{ type: "command", command: cmd.sh, timeout }];
      return { ...doc, [name]: group };
    },
    empty: (doc) => Object.keys(doc).length === 0,
  };
}

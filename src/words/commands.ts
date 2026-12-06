// The one source for the commands Owl names to the person (LLD 4d "Commands"; Vanguard records 924 and 925). Claude Code
// runs a plug-in skill only as `/<plug-in>:<skill>`, so every text names that form; flags are internal to the CLI and are
// never shown. Other tools have no skills: there the form is the CLI line `owl <command> --tool=<id>` (LLD §5, uninstall).
import { DEFAULT_TOOL, type ToolId } from "../adapters/types.js";
import { identity } from "../config.js";

/** `onepeek-owl` in prod; `onepeek-owl-preprod` and `onepeek-owl-local` elsewhere (T254). */
export const PLUGIN_NAME = identity().pluginName;

/** One skill folder per verb (`skills/<verb>/SKILL.md`), no frontmatter `name`. */
export const VERBS = ["connect", "reset", "status", "projects", "pause", "resume", "off", "disconnect"] as const;
export type Verb = (typeof VERBS)[number];

/** Only the person starts these (LLD 4d, record 926): the CLI run inside Claude Code needs a typed ticket. */
export const TYPED_VERBS = ["connect", "reset", "disconnect", "projects"] as const satisfies readonly Verb[];
export type TypedVerb = (typeof TYPED_VERBS)[number];

/** The CLI command each verb runs. */
export const CLI_OF: Record<Verb, string> = { connect: "connect", reset: "connect --reset", status: "status", projects: "choices", pause: "pause", resume: "resume", off: "off", disconnect: "uninstall" };

/** The command the person types: `/onepeek-owl:<verb>` (with ` here` for this project), or the CLI line for another tool. */
export function cmd(verb: Verb, o: { here?: boolean; tool?: ToolId } = {}): string {
  const tool = o.tool ?? DEFAULT_TOOL;
  if (tool === DEFAULT_TOOL) return `/${PLUGIN_NAME}:${verb}${o.here ? " here" : ""}`;
  return `owl ${CLI_OF[verb]}${o.here ? " --here" : ""} --tool=${tool}`;
}

/** The projects verb and its command, named once here (the privacy test keeps the bare word out of other files). */
export const PROJECTS_VERB = "projects" satisfies Verb;
export const PROJECTS_CMD = cmd(PROJECTS_VERB);

/** The plug-in's own removal line (Claude Code's command). */
export const UNINSTALL_PLUGIN = `/plugin uninstall ${PLUGIN_NAME}@${identity().marketplace}`;

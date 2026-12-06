// Unknown capitalised names (LLD 4e "Private names"; the device form of UC-WRK-034). In an insight text a word with an
// upper-case letter passes only when it is a public technology (tech.ts), one of the same answer's skills, a month or
// weekday, the word I, or the first word of a sentence that is a common word. Any other capitalised word is a possible
// internal name: a product, a project, a person, an employer. Pure; device only (the server has no such rule).
import { isListedWord } from "./words.js";
import { TECH } from "./tech.js";
const CALENDAR = new Set("january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday".split(" "));
// Words that start sentences in a work report and are not in the identifier word list (words.ts): function words and the
// base form of report verbs. A suffix (s, es, ed, d, ing, ly) is read off by `common`.
const STARTERS = new Set(`a an the this that these those it its he she they them their his her we our you your i there here then when while where
  what which who whose why how if once since because although though unless until whether both either neither each every
  all any some most many much more less few several other another such no not only also even just still again already
  first second third next last finally later earlier now today yesterday tomorrow before after during between among within
  without across along around through throughout over under above below behind beside beyond against toward towards into
  onto upon off out up down in on at by for from of to with about as per via and or but so yet nor one two three four five
  six seven eight nine ten half together instead however therefore meanwhile overall afterwards additionally separately
  achieve adapt address adopt advise agree aim analyse analyze argue arrange ask assess assist automate avoid
  become begin bring broaden catch challenge choose chose clarify coach collaborate collect communicate compare conclude
  conduct consider consolidate construct consult contribute cooperate correct craft cut decide decompose deepen deliver
  demonstrate describe determine develop devise diagnose discover discuss distinguish draw drive earn eliminate emphasise
  emphasize enable encourage engineer enhance ensure establish evaluate examine exercise expand experiment explain explore
  facilitate figure find fine finish fix focus follow formulate found gain gather gave get give got grow guide harden help
  hold identify illustrate implement improve include increase influence inform insist inspect instruct integrate interpret
  introduce investigate isolate iterate judge justify keep kept lead learn led let lift look made maintain make manage
  mentor migrate minimise minimize model modernise modernize narrow navigate negotiate notice observe obtain orchestrate
  organise organize outline overcome oversee own pair perform persuade pick pin pinpoint pilot plan practise practice
  prepare present prevent prioritise prioritize probe produce propose prove provide pursue push put question raise ran
  rather reach read realise realize reason rebuild recognise recognize recommend reconcile recover redesign reduce refactor
  refine reframe refuse reject relate rely remove reorganise reorganize repair replace reproduce require research reshape
  resolve respond restructure rethink retire reuse reveal revise rework rewrite rewrote root saw scope see seek set shape
  share ship shorten show simplify solve sought speed spot stabilise stabilize standardise standardize steer strengthen
  structure study suggest supervise surface take taught teach tell think thought tighten took trace train translate treat
  tried troubleshoot try tune turn uncover understand understood unify use weigh went widen won work wrote wrap
  careful clear close complex consistent correct deep deliberate detailed difficult early effective efficient entire
  extensive fast good great hard heavy high important independent initial large late little long low main major minor
  multiple new old open overall particular quick rapid real recent repeated rigorous robust separate short significant
  similar slow small solid specific steady strong subtle thorough tight various whole wide
  built rebuilt cover began brought caught drew drove grew held knew sent spent told written lost met paid sped spoke stood
  left felt dealt came became chosen done given known seen shown taken driven broke broken beat fought hit ran run begun
  amount payment payout invoice price cost total balance budget order customer client user people person team teammate
  colleague member manager engineer developer designer reviewer stakeholder vendor partner company business product
  project feature system service tool platform application report result outcome number figure rate ratio share average
  change difference problem issue bug defect incident outage failure risk gap delay goal target scope plan step stage
  phase part piece area side kind sort way method approach technique practice principle pattern strategy process
  procedure workflow effort task job duty role decision choice option reason cause effect impact benefit trade lesson
  meeting discussion question answer feedback comment note document documentation guide example case scenario
  requirement constraint assumption estimate deadline milestone release launch rollout adoption growth demand
  everything something nothing anything everyone someone anyone nobody
  exponential linear quadratic logarithmic numerical statistical mathematical geometric algebraic probabilistic
  arithmetic reconciliation accounting finance financial billing pricing forecasting reporting planning budgeting
  analysis analytics automation optimisation optimization observability reliability scalability availability
  accessibility usability maintainability security privacy compliance governance leadership mentoring mentorship
  communication collaboration negotiation facilitation presentation documentation estimation prioritisation
  prioritization ownership teamwork management engineering architecture infrastructure integration deployment
  delivery debugging profiling benchmarking refactoring modelling modeling simulation visualisation visualization
  localisation localization internationalisation internationalization experimentation instrumentation orchestration
  virtualisation virtualization containerisation containerization concurrency parallelism idempotency resilience
  distributed asynchronous synchronous incremental continuous agile functional technical operational
  organisational organizational strategic analytical critical creative cross quality data driven oriented based
  backoff throttling batching caching chunking deduplication normalisation normalization serialisation serialization
  tokenisation tokenization vectorisation vectorization regression classification clustering inference evaluation
  writing speaking thinking learning teaching reading solving making hiring onboarding incident postmortem retrospective`
    .split(/\s+/)
    .filter((w) => w !== ""));
const ENDINGS = ["s", "es", "ed", "d", "ing", "ly"];
function common(w) {
    if (STARTERS.has(w) || isListedWord(w))
        return true;
    for (const e of ENDINGS) {
        if (w.length - e.length < 3 || !w.endsWith(e))
            continue;
        const base = w.slice(0, -e.length);
        // shipped -> ship, migrated/migrating -> migrate, clarified -> clarify
        const forms = [base, `${base}e`, base.replace(/(.)\1$/, "$1"), base.replace(/i$/, "y")];
        if (forms.some((f) => STARTERS.has(f) || isListedWord(f)))
            return true;
    }
    return false;
}
// A word with its inner joins: Node.js, C++, C#, PostgreSQL-backed, Wi-Fi. An apostrophe ends it, so a possessive is its name.
const WORD = /[\p{L}\p{N}]+(?:[.+#/-]+[\p{L}\p{N}]+)*[+#]*/gu;
const HAS_UPPER = /\p{Lu}/u;
const known = (w) => {
    const l = w.toLowerCase();
    return TECH.has(l) || CALENDAR.has(l) || w === "I";
};
/**
 * True when the text holds a capitalised word that is not known to be public. The answer's skills do not vouch for a
 * name: a private name listed as a skill would otherwise carry itself into every text (review of T276).
 */
export function properHit(input) {
    const text = input.normalize("NFKC");
    const allowed = known;
    for (const m of text.matchAll(WORD)) {
        const word = m[0];
        if (!HAS_UPPER.test(word) || allowed(word))
            continue;
        const before = text.slice(0, m.index).trimEnd();
        const first = before === "" || /[.!?]$/.test(before);
        const parts = word.split(/[.+#/-]+/).filter((p) => p !== "");
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            if (!HAS_UPPER.test(p) || allowed(p) || p.length === 1)
                continue; // one letter is never a name (N+1, A/B)
            // the first word of a sentence carries its capital by grammar: it passes when it is an ordinary word
            if (first && i === 0 && /^\p{Lu}\p{Ll}*$/u.test(p) && common(p.toLowerCase()))
                continue;
            return true;
        }
    }
    return false;
}
/**
 * True when a skill holds a capitalised word that is not known to be public. A skill is a short title, so an ordinary
 * word passes in any place ("Unit testing", "Code Review"); anything else with a capital must be a listed technology.
 */
export function skillHit(input) {
    const text = input.normalize("NFKC").trim();
    if (TECH.has(text.toLowerCase()))
        return false;
    for (const m of text.matchAll(WORD)) {
        const word = m[0];
        if (!HAS_UPPER.test(word) || known(word))
            continue;
        for (const p of word.split(/[.+#/-]+/)) {
            if (p === "" || !HAS_UPPER.test(p) || known(p) || p.length === 1)
                continue;
            if (/^\p{Lu}\p{Ll}*$/u.test(p) && common(p.toLowerCase()))
                continue;
            return true;
        }
    }
    return false;
}

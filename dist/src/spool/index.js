// The encrypted, append-only spool (AIP-D5, D9). Every line is AES-256-GCM sealed with its line number as associated data,
// so a reordered, removed or altered line fails to open. Entries are events; the state of an item is the fold of its
// events. Drafts are unsigned; a record is signed only inside a send, under the file lock (AIP-D12), so a
// draft that may no longer be sent can be deleted without a gap. Every append happens under that lock: the line
// index is part of the associated data, so two writers at once would seal two lines with the same index.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { open, seal } from "../keystore/crypto.js";
export class Spool {
    file;
    key;
    constructor(file, key) {
        this.file = file;
        this.key = key;
    }
    lines() {
        return existsSync(this.file) ? readFileSync(this.file, "utf8").split("\n").filter(Boolean) : [];
    }
    append(ev) {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        const n = this.lines().length;
        const half = n > 0 && !readFileSync(this.file, "utf8").endsWith("\n"); // a write that was cut off: never joined to this one
        appendFileSync(this.file, (half ? "\n" : "") + seal(this.key, Buffer.from(JSON.stringify(ev)), `spool:${n}`) + "\n", { mode: 0o600 });
        chmodSync(this.file, 0o600);
    }
    /** Replaces the whole file with these events, atomically (state/migrate.ts; the lock is held). */
    rewrite(events) {
        if (events.length === 0) {
            rmSync(this.file, { force: true });
            return;
        }
        const tmp = `${this.file}.tmp`;
        writeFileSync(tmp, events.map((ev, n) => seal(this.key, Buffer.from(JSON.stringify(ev)), `spool:${n}`) + "\n").join(""), { mode: 0o600 });
        renameSync(tmp, this.file);
    }
    /** Deletes drafts with their content. One whose bytes may have been sent leaves only its place and hashes: the server is asked. */
    forget(ids) {
        if (ids.size === 0)
            return;
        const out = [];
        const { events } = this.events();
        const signed = new Map(this.items().flatMap((i) => {
            const env = i.state === "signed" ? i.signed : i.maybe;
            return ids.has(i.id) && env ? [[i.id, { created: i.created, env }]] : [];
        }));
        for (const e of events) {
            if (!ids.has(e.id))
                out.push(e);
            const it = signed.get(e.id);
            if (!it || !signed.delete(e.id))
                continue;
            const { seq, prev_hash, install_id } = it.env.record;
            out.push({ t: "lost", id: e.id, at: it.created, install_id, seq, prev_hash, record_hash: it.env.record_hash, ...(it.env.record.kind === "held" || it.env.record.kind === "expired" ? { gap: true } : {}) });
        }
        this.rewrite(out);
    }
    /** Every event in order, plus the index of the first line that failed to open (edit, removal or reorder). */
    events() {
        const events = [];
        let bad;
        this.lines().forEach((l, i) => {
            try {
                events.push(JSON.parse(open(this.key, l, `spool:${i}`).toString("utf8")));
            }
            catch {
                bad ??= i;
            }
        });
        return { events, firstBadLine: bad };
    }
    items() {
        const m = new Map();
        for (const e of this.events().events) {
            if (e.t === "pending") {
                m.set(e.id, { id: e.id, state: "pending", created: e.at, draft: e.draft, ...(e.install_id ? { boundTo: e.install_id } : {}) });
                continue;
            }
            if (e.t === "lost") {
                m.set(e.id, { id: e.id, state: "lost", created: e.at, installId: e.install_id, lost: { seq: e.seq, prev_hash: e.prev_hash, record_hash: e.record_hash, ...(e.gap ? { gap: e.gap } : {}), ...(e.others ? { others: e.others } : {}) } });
                continue;
            }
            let it = m.get(e.id);
            if (!it && e.t === "sent") {
                // its earlier entries were damaged: the receipt alone still says which record the server holds
                it = { id: e.id, state: "sent", created: e.at };
                m.set(e.id, it);
            }
            if (!it)
                continue;
            if (e.t === "trimmed") {
                it.trimmed = true;
                const c = it.draft?.content;
                if (it.draft && (c?.kind === "insights" || (c && "outcome" in c && c.outcome === "insights"))) {
                    const left = (c.skills ?? []).filter((_, i) => !e.skills.includes(i));
                    it.draft = { ...it.draft, content: { ...c, items: c.items.filter((_, i) => !e.items.includes(i)), skills: left } };
                }
            }
            else if (e.t === "signed") {
                it.state = "signed";
                it.signed = e.env;
                it.installId = e.install_id;
                delete it.maybe;
            }
            else if (e.t === "unsigned") {
                if (it.state !== "signed")
                    continue;
                if (e.maybe && it.signed && !it.lost)
                    it.maybe = it.signed;
                delete it.signed;
                if (!it.lost)
                    delete it.installId;
                it.state = it.lost ? "lost" : it.held ? "held" : "pending";
            }
            else if (e.t === "sent") {
                it.state = "sent";
                it.receipt = e.receipt;
                it.installId ??= e.receipt.install_id;
            }
            else if (e.t === "held") {
                it.state = "held";
                it.held = true;
                it.reason = e.reason;
            }
            else if (e.t === "stored") {
                it.state = "stored";
                delete it.signed; // the question was refused: the server holds the lost record at this seq
            }
            else if (e.t === "dropped") {
                it.state = "dropped";
                it.reason = e.why;
            }
        }
        return [...m.values()].sort((a, b) => a.created - b.created);
    }
    /** The newest record of this install that the server holds or was sent: the chain head the next record must extend. */
    head(installId) {
        const heads = this.items().filter((i) => i.installId === installId).flatMap((i) => (i.signed ? [{ seq: i.signed.record.seq, record_hash: i.signed.record_hash }] : i.receipt ? [{ seq: i.receipt.seq, record_hash: i.receipt.record_hash }] : i.state === "stored" && i.lost ? [i.lost] : []));
        return heads.sort((a, b) => a.seq - b.seq).pop();
    }
    /** Records only the server holds (a lost receipt): their place and hashes. */
    stored(installId) {
        return new Map(this.items().flatMap((i) => (i.state === "stored" && i.lost && i.installId === installId ? [[i.lost.seq, i.lost]] : [])));
    }
    chain(installId) {
        return this.items().filter((i) => i.signed && i.installId === installId).map((i) => i.signed).sort((a, b) => a.record.seq - b.record.seq);
    }
}

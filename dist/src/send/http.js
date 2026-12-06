// THE network module (AIP-H1): the only file that calls `fetch`. No redirects are followed and no other host is ever
// tried (WRK 38): a refusal ends the attempt.
import { dpopProof } from "../sign/keys.js";
import { reasonOf } from "./contract.js";
/** Sending was no longer allowed right before a request: that request was not made. */
export class NotNow extends Error {
}
export class Api {
    base;
    signer;
    fetchImpl;
    nonce;
    constructor(base, signer, fetchImpl = fetch, nonce) {
        this.base = base;
        this.signer = signer;
        this.fetchImpl = fetchImpl;
        this.nonce = nonce;
    }
    async once(method, path, o) {
        const url = this.base + path;
        const headers = { DPoP: dpopProof(this.signer, { method, url, ...(this.nonce ? { nonce: this.nonce } : {}), ...(o.token ? { accessToken: o.token } : {}) }), Accept: "application/json" };
        if (o.token)
            headers["Authorization"] = `DPoP ${o.token}`;
        let body;
        if (o.json !== undefined) {
            headers["Content-Type"] = "application/json";
            body = JSON.stringify(o.json);
        }
        else if (o.form) {
            headers["Content-Type"] = "application/x-www-form-urlencoded";
            body = new URLSearchParams(o.form).toString();
        }
        if (o.may && !o.may())
            throw new NotNow();
        const res = await this.fetchImpl(url, { method, headers, ...(body !== undefined ? { body } : {}), redirect: "error", signal: AbortSignal.timeout(20_000) });
        const n = res.headers.get("DPoP-Nonce");
        if (n)
            this.nonce = n;
        let parsed;
        try {
            parsed = JSON.parse(await res.text());
        }
        catch {
            parsed = undefined;
        }
        const reason = reasonOf(parsed);
        const oauthError = parsed && typeof parsed === "object" && typeof parsed.error === "string" ? (parsed.error) : undefined;
        const ra = Number(res.headers.get("Retry-After"));
        return { status: res.status, body: parsed, ...(reason ? { reason } : {}), ...(oauthError ? { oauthError } : {}), ...(Number.isFinite(ra) && ra > 0 ? { retryAfter: ra } : {}) };
    }
    /** One call; when the server asks for its DPoP nonce, the same call is repeated once with it (RFC 9449 s8). */
    async call(method, path, o = {}) {
        let r = await this.once(method, path, o);
        if ((r.oauthError === "use_dpop_nonce" || r.reason === "dpop_nonce_required") && this.nonce)
            r = await this.once(method, path, o);
        return r;
    }
}

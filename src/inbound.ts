/**
 * Hands a chat message to Mailflare the way its Cloudflare email relay does: POST /api/inbound with the raw message,
 * the envelope in headers, and an HMAC-SHA256 "v2" signature with INBOUND_WEBHOOK_SECRET. This is the relay's public
 * contract (src/lib/email/intake-signature.ts, deploy/cloudflare-email-relay), so the plugin needs no core code to
 * deliver mail, and the usual intake runs: routing rules, threading, notifications, auto-drafts.
 */

function hex(buffer: ArrayBuffer): string {
	return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** `v2\n<timestamp>\n<from>\n<to>\n<header map JSON>\n` + raw body, HMAC-SHA256, hex. */
export async function signInboundV2(secret: string, raw: Uint8Array, from: string, to: string, headers: string, timestamp: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const prefix = new TextEncoder().encode(`v2\n${timestamp}\n${from}\n${to}\n${headers}\n`);
	const data = new Uint8Array(prefix.byteLength + raw.byteLength);
	data.set(prefix, 0);
	data.set(raw, prefix.byteLength);
	return hex(await crypto.subtle.sign("HMAC", key, data));
}

export type InboundTarget = { url: string; secret: string };

export type InboundResult = { action?: string; reason?: string; error?: string };

/**
 * Header map the intake reads (lower-case names, like the relay sends). Only what routing and threading need; the raw
 * message stays authoritative.
 */
export function headerMap(headers: Record<string, string>): string {
	return JSON.stringify(Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])));
}

export async function deliverToMailflare(
	target: InboundTarget,
	input: { from: string; to: string; raw: Uint8Array; headers: Record<string, string> },
	fetcher: typeof fetch = fetch,
	nowSeconds = Math.floor(Date.now() / 1000),
): Promise<InboundResult> {
	const timestamp = String(nowSeconds);
	const map = headerMap(input.headers);
	const signature = await signInboundV2(target.secret, input.raw, input.from, input.to, map, timestamp);
	const response = await fetcher(target.url, {
		method: "POST",
		headers: {
			"Content-Type": "message/rfc822",
			"x-mailflare-from": input.from,
			"x-mailflare-to": input.to,
			"x-mailflare-headers": map,
			"x-mailflare-timestamp": timestamp,
			"x-mailflare-signature": signature,
		},
		// Uint8Array is a valid body at run time; TypeScript's DOM types only accept ArrayBuffer-backed views.
		body: input.raw as Uint8Array<ArrayBuffer>,
	});
	const body = (await response.json().catch(() => ({}))) as InboundResult;
	// 409 is the replay guard: the same signed request was already stored.
	if (!response.ok && response.status !== 409) throw new Error(`Mailflare refused the message (${response.status}): ${body.error ?? "no detail"}`);
	return body;
}

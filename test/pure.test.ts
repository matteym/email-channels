import assert from "node:assert/strict";
import { test } from "node:test";
import { channelMessageId, conversationSubject, formatChannelAddress, parseChannelAddress } from "../src/address";
import { deliverToMailflare, signInboundV2 } from "../src/inbound";
import { buildChatMail } from "../src/mime";
import { parseTemplateCommand, replyText } from "../src/reply";

const DOMAIN = "chat.example.com";

test("addresses round-trip and only match this installation's channels", () => {
	const address = formatChannelAddress(DOMAIN, { channel: "whatsapp", userId: "33612345678" });
	assert.equal(address, "33612345678@whatsapp.chat.example.com");
	assert.deepEqual(parseChannelAddress(DOMAIN, `Jean <${address.toUpperCase()}>`), { channel: "whatsapp", userId: "33612345678" }, "host case does not matter");
	assert.deepEqual(parseChannelAddress(DOMAIN, `"Jean" <${address}>`), { channel: "whatsapp", userId: "33612345678" });
	assert.deepEqual(parseChannelAddress(DOMAIN, "-1001234@telegram.CHAT.example.com"), { channel: "telegram", userId: "-1001234" });
	assert.equal(parseChannelAddress(DOMAIN, "33612345678@sms.chat.example.com"), null);
	assert.equal(parseChannelAddress(DOMAIN, "jean@example.com"), null);
	assert.equal(parseChannelAddress(DOMAIN, "a b@whatsapp.chat.example.com"), null);
	assert.throws(() => formatChannelAddress(DOMAIN, { channel: "telegram", userId: "x y" }));
});

test("message ids are stable and safe", () => {
	assert.equal(channelMessageId(DOMAIN, "whatsapp", "wamid.HBgL=="), "<whatsapp.wamid.HBgL==@chat.example.com>");
	assert.equal(channelMessageId(DOMAIN, "telegram", "12:34"), "<telegram.12_3a34@chat.example.com>");
	assert.equal(conversationSubject("instagram", "Ana\nB"), "Instagram · Ana B");
});

test("v2 signature matches Mailflare's verifyInboundSignatureV2 (vector from src/lib/email/intake-signature.ts)", async () => {
	const raw = new TextEncoder().encode("From: a\r\n\r\nhello");
	const signature = await signInboundV2("s3cret", raw, "1@whatsapp.chat.example.com", "hub@chat.example.com", '{"subject":"x"}', "1765650000");
	assert.equal(signature, "75939f89627acc34e8ea24cda2022f67292035ba3dfa2885526ee473f6e1caa1");
});

test("delivery posts the relay's headers and accepts a replay", async () => {
	const calls: { url: string; init: RequestInit }[] = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		return new Response(JSON.stringify(calls.length === 1 ? { action: "store" } : { error: "Replayed request" }), { status: calls.length === 1 ? 200 : 409 });
	}) as unknown as typeof fetch;
	const input = { from: "1@telegram.chat.example.com", to: "hub@chat.example.com", raw: new TextEncoder().encode("x"), headers: { Subject: "Telegram · A" } };
	assert.deepEqual(await deliverToMailflare({ url: "http://127.0.0.1:3000/api/inbound", secret: "s" }, input, fetcher, 100), { action: "store" });
	await deliverToMailflare({ url: "http://127.0.0.1:3000/api/inbound", secret: "s" }, input, fetcher, 100);
	const headers = calls[0].init.headers as Record<string, string>;
	assert.equal(headers["x-mailflare-from"], input.from);
	assert.equal(headers["x-mailflare-headers"], '{"subject":"Telegram · A"}');
	assert.equal(headers["x-mailflare-timestamp"], "100");
	assert.match(headers["x-mailflare-signature"], /^[0-9a-f]{64}$/);
	const refused = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
	await assert.rejects(deliverToMailflare({ url: "u", secret: "s" }, input, refused), /refused the message \(401\)/);
});

test("chat mail is deterministic, threaded and encodes non-ASCII", async () => {
	const mail = {
		from: { name: "Zoé Martin", address: "33612345678@whatsapp.chat.example.com" },
		to: "hub@chat.example.com",
		subject: "WhatsApp · Zoé Martin",
		messageId: "<whatsapp.wamid.2@chat.example.com>",
		inReplyTo: "<whatsapp.wamid.1@chat.example.com>",
		date: new Date("2026-12-13T10:00:00Z"),
		text: "Bonjour, c'est possible demain ?",
		attachments: [{ filename: "photo.jpg", mimeType: "image/jpeg", data: new Uint8Array([1, 2, 3]) }],
	};
	const first = new TextDecoder().decode(await buildChatMail(mail));
	const second = new TextDecoder().decode(await buildChatMail(mail));
	assert.equal(first, second);
	assert.match(first, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <33612345678@whatsapp\.chat\.example\.com>\r\n/);
	assert.match(first, /\r\nIn-Reply-To: <whatsapp\.wamid\.1@chat\.example\.com>\r\nReferences: <whatsapp\.wamid\.1@chat\.example\.com>\r\n/);
	assert.match(first, /\r\nDate: Sun, 13 Dec 2026 10:00:00 \+0000\r\n/);
	assert.match(first, /Content-Type: multipart\/mixed; boundary="=_ec_[0-9A-Za-z]+"\r\n\r\n--/);
	assert.match(first, /Content-Disposition: attachment; filename="photo\.jpg"\r\n\r\nAQID\r\n/);
	const plain = new TextDecoder().decode(await buildChatMail({ ...mail, attachments: [], inReplyTo: null }));
	assert.doesNotMatch(plain, /In-Reply-To/);
	assert.match(plain, /MIME-Version: 1\.0\r\nContent-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n/);
});

test("reply text drops quotes and signatures", () => {
	assert.equal(replyText({ text: "Oui, demain 14h.\n\nLe ven. 12 déc. 2026, Jean a écrit :\n> Bonjour" }), "Oui, demain 14h.");
	assert.equal(replyText({ text: "Ok\n-- \nMatt" }), "Ok");
	assert.equal(replyText({ text: "Thanks!\nOn Fri, Dec 12, 2026 at 10:00 Jean wrote:\n> hi" }), "Thanks!");
	assert.equal(replyText({ html: "<p>Merci &amp; à bientôt</p><blockquote>ancien</blockquote><div>2e ligne</div>" }), "Merci & à bientôt\n2e ligne");
});

test("template command", () => {
	assert.deepEqual(parseTemplateCommand("/template appointment_reminder fr | demain 14h | Salle B"), { name: "appointment_reminder", language: "fr", parameters: ["demain 14h", "Salle B"] });
	assert.deepEqual(parseTemplateCommand("/template hello_world en_US"), { name: "hello_world", language: "en_US", parameters: [] });
	assert.equal(parseTemplateCommand("Bonjour /template x"), null);
});

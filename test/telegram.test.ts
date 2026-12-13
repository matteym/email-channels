import assert from "node:assert/strict";
import { test } from "node:test";
import { getBot } from "../src/bot";
import { loadConfig } from "../src/config";
import { emailTransport } from "../src/transport";

const env = {
	CHANNELS_DOMAIN: "chat.example.com",
	CHANNELS_MAILBOX: "hub@chat.example.com",
	INBOUND_WEBHOOK_SECRET: "inbound-secret",
	CHANNELS_INBOUND_URL: "http://mailflare.test/api/inbound",
	TELEGRAM_BOT_TOKEN: "123:abc",
	TELEGRAM_WEBHOOK_SECRET_TOKEN: "tg-secret",
};

type Call = { url: string; init?: RequestInit };

function fakeNetwork(calls: Call[]) {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		calls.push({ url, init });
		if (url.includes("/getMe")) return Response.json({ ok: true, result: { id: 123, is_bot: true, first_name: "Hub", username: "hub_bot" } });
		if (/\/send(Message|RichMessage)$/.test(url)) return Response.json({ ok: true, result: { message_id: 77, date: 1765620000, chat: { id: 4242, type: "private" }, from: { id: 123, is_bot: true, first_name: "Hub" }, text: "sent" } });
		if (url.startsWith("http://mailflare.test/")) return Response.json({ action: "store" });
		return Response.json({ ok: true, result: true });
	}) as typeof fetch;
}

test("a Telegram message becomes a signed mail, and a mail reply goes back to Telegram", async () => {
	const calls: Call[] = [];
	const realFetch = globalThis.fetch;
	globalThis.fetch = fakeNetwork(calls);
	try {
		const loaded = loadConfig(env);
		assert.ok(loaded.config);
		assert.deepEqual(loaded.config.enabled, ["telegram"]);
		const bot = await getBot(env, loaded.config);

		const update = { update_id: 1, message: { message_id: 10, date: 1765620000, chat: { id: 4242, type: "private", first_name: "Zoé" }, from: { id: 4242, is_bot: false, first_name: "Zoé", last_name: "Martin" }, text: "Bonjour, vous êtes ouverts samedi ?" } };
		const forged = await bot.chat.webhooks.telegram(new Request("https://mail.test/api/plugins/email-channels/telegram", { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "wrong" }, body: JSON.stringify(update) }));
		assert.equal(forged.status, 401, "a webhook without the secret token is refused");

		const pending: Promise<unknown>[] = [];
		const response = await bot.chat.webhooks.telegram(
			new Request("https://mail.test/api/plugins/email-channels/telegram", { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "tg-secret" }, body: JSON.stringify(update) }),
			{ waitUntil: (task) => { pending.push(task); } },
		);
		assert.equal(response.status, 200);
		await Promise.all(pending);

		const inbound = calls.find((call) => call.url === "http://mailflare.test/api/inbound");
		assert.ok(inbound, "the message was posted to Mailflare");
		const headers = inbound.init!.headers as Record<string, string>;
		assert.equal(headers["x-mailflare-from"], "4242@telegram.chat.example.com");
		assert.equal(headers["x-mailflare-to"], "hub@chat.example.com");
		const raw = new TextDecoder().decode(inbound.init!.body as Uint8Array);
		assert.match(raw, /Message-ID: <telegram\.[^>]+@chat\.example\.com>/);
		assert.match(raw, /Subject: =\?UTF-8\?B\?/);
		assert.ok(Buffer.from(raw.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString().includes("ouverts samedi"));

		assert.equal(emailTransport.claims(env, ["4242@telegram.chat.example.com"]), true);
		assert.equal(emailTransport.claims(env, ["someone@example.com"]), false);
		assert.throws(() => emailTransport.claims(env, ["4242@telegram.chat.example.com", "someone@example.com"]), /separately/);

		const sent = await emailTransport.send(env, { from: "hub@chat.example.com", to: ["Zoé <4242@telegram.chat.example.com>"], subject: "Re: Telegram · Zoé Martin", text: "Oui, de 9h à 18h.\n\nLe sam. 13 déc. 2026, Zoé a écrit :\n> Bonjour" }, "job-1");
		const sends = calls.filter((call) => /\/send(Message|RichMessage)$/.test(call.url));
		assert.equal(sends.length, 1, "the reply went to the Bot API once");
		const body = JSON.parse(String(sends[0].init!.body));
		assert.equal(String(body.chat_id), "4242");
		assert.equal(body.text ?? body.rich_message?.markdown, "Oui, de 9h à 18h.");
		assert.match(sent.messageId, /^<telegram\.[^>]+@chat\.example\.com>$/);

		const again = await emailTransport.send(env, { from: "hub@chat.example.com", to: ["4242@telegram.chat.example.com"], subject: "x", text: "Oui, de 9h à 18h." }, "job-1");
		assert.equal(again.messageId, sent.messageId, "a retried job is not sent twice");
		assert.equal(calls.filter((call) => /\/send(Message|RichMessage)$/.test(call.url)).length, 1);
	} finally {
		globalThis.fetch = realFetch;
	}
});

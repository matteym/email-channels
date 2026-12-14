import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../src/index";

const route = (method: string, path: string) => plugin.routes!.find((item) => item.method === method && item.path === path)!;
const ctx = (env: Record<string, string>) => ({ pluginId: "email-channels", log: () => {}, env }) as never;

test("setup/telegram registers the webhook URL and secret with the Bot API (primary admin only)", async () => {
	const setup = route("POST", "setup/telegram");
	assert.equal(setup.permission, "primary");
	assert.equal(setup.public, undefined);

	const missing = await setup.handler({ request: new Request("https://mail.test/x", { method: "POST" }), params: {}, user: null }, ctx({}));
	assert.equal(missing.status, 400);

	const realFetch = globalThis.fetch;
	const calls: { url: string; body: Record<string, unknown> }[] = [];
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		calls.push({ url, body: JSON.parse(String(init.body)) });
		return Response.json({ ok: true, result: true, description: "Webhook was set" });
	}) as typeof fetch;
	try {
		const response = await setup.handler(
			{ request: new Request("https://mail.test/x", { method: "POST" }), params: {}, user: null },
			ctx({ TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_WEBHOOK_SECRET_TOKEN: "tg-secret", APP_URL: "https://mail.example.com/" }),
		);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { ok: true, description: "Webhook was set" });
		assert.equal(calls[0].url, "https://api.telegram.org/bot123:abc/setWebhook");
		assert.equal(calls[0].body.url, "https://mail.example.com/api/plugins/email-channels/telegram");
		assert.equal(calls[0].body.secret_token, "tg-secret");
	} finally {
		globalThis.fetch = realFetch;
	}
});

test("webhook routes are public and refuse unknown or unconfigured channels", async () => {
	const post = route("POST", ":channel");
	assert.equal(post.public, true);
	const request = new Request("https://mail.test/x", { method: "POST", body: "{}" });
	assert.equal((await post.handler({ request, params: { channel: "sms" }, user: null }, ctx({}))).status, 404);
	const env = { CHANNELS_DOMAIN: "chat.example.com", CHANNELS_MAILBOX: "hub@example.com", INBOUND_WEBHOOK_SECRET: "s" };
	const off = await post.handler({ request, params: { channel: "whatsapp" }, user: null }, ctx(env));
	assert.equal(off.status, 404);
	assert.match((await off.json()).error, /WhatsApp is not configured/);
});

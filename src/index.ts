import { definePlugin, type PluginContext, type PluginRoute } from "@mailflare/plugin-sdk";
import { CHANNEL_LABELS, CHANNELS, isChannel } from "./address";
import { getBot } from "./bot";
import { ENV_NAMES, loadConfig, missingSettings, readSetting } from "./config";
import { emailTransport } from "./transport";

/** Meta and Telegram call these; each adapter verifies its own signature (X-Hub-Signature-256, Telegram secret token). */
function webhook(method: "GET" | "POST"): PluginRoute {
	return {
		method,
		path: ":channel",
		public: true,
		rateLimit: 1200,
		handler: async ({ request, params }, ctx) => {
			const channel = params.channel;
			if (!isChannel(channel)) return Response.json({ error: "Unknown channel" }, { status: 404 });
			const loaded = loadConfig(ctx.env);
			if (!loaded.config || !loaded.config.enabled.includes(channel)) return Response.json({ error: `${CHANNEL_LABELS[channel]} is not configured` }, { status: 404 });
			const bot = await getBot(ctx.env, loaded.config);
			const handle = (bot.chat.webhooks as Record<string, (request: Request, options?: { waitUntil?: (task: Promise<unknown>) => void }) => Promise<Response>>)[channel];
			// Node keeps running after the answer; a failure is logged, and the platform's retry delivers the message again.
			return handle(request, { waitUntil: (task) => { task.catch((error) => ctx.log(`${channel} message not delivered`, error)); } });
		},
	};
}

/** Registers the Telegram webhook (URL + secret token) with the Bot API. Primary administrator only. */
const telegramSetup: PluginRoute = {
	method: "POST",
	path: "setup/telegram",
	permission: "primary",
	handler: async (_input, ctx) => {
		const token = readSetting(ctx.env, "TELEGRAM_BOT_TOKEN");
		const secret = readSetting(ctx.env, "TELEGRAM_WEBHOOK_SECRET_TOKEN");
		const origin = readSetting(ctx.env, "APP_URL");
		if (!token || !secret || !origin) return Response.json({ error: "TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET_TOKEN and APP_URL are needed" }, { status: 400 });
		const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ url: `${origin.replace(/\/$/, "")}/api/plugins/email-channels/telegram`, secret_token: secret, allowed_updates: ["message", "edited_message", "callback_query"] }),
		});
		const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string };
		return Response.json({ ok: !!body.ok, description: body.description ?? null }, { status: body.ok ? 200 : 502 });
	},
};

function setupCheck(ctx: PluginContext) {
	const loaded = loadConfig(ctx.env);
	if (!loaded.config) return { status: "missing" as const, message: "Messaging channels are not configured", fix: `Set ${loaded.missing.join(", ")}` };
	const off = CHANNELS.filter((channel) => !loaded.config.enabled.includes(channel));
	if (!loaded.config.enabled.length) return { status: "warning" as const, message: "No messaging channel is configured", fix: off.map((channel) => `${CHANNEL_LABELS[channel]}: ${missingSettings(ctx.env, channel).join(", ")}`).join("; ") };
	return {
		status: "ok" as const,
		message: `On: ${loaded.config.enabled.map((channel) => CHANNEL_LABELS[channel]).join(", ")}. Conversations arrive in ${loaded.config.mailbox}. Webhooks: <APP_URL>/api/plugins/email-channels/<channel>.`,
		...(off.length ? { fix: `Off: ${off.map((channel) => CHANNEL_LABELS[channel]).join(", ")}` } : {}),
	};
}

export default definePlugin({
	id: "email-channels",
	version: "1.0.0",
	mailflare: ">=0.6.0",
	name: "Messaging channels",
	description: "WhatsApp, Instagram, Messenger and Telegram conversations as mail threads, answered from the inbox or by the Assistant.",
	requires: ["app-email"],
	capabilities: ["env"],
	env: [...ENV_NAMES],
	routes: [webhook("GET"), webhook("POST"), telegramSetup],
	registers: {
		"setup.checks": [{ id: "email-channels", title: "Messaging channels", run: setupCheck }],
		tools: async () => (await import("./tools")).channelTools,
		services: { "email.transport.v1": emailTransport },
	},
});

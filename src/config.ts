import { isChannel, type Channel } from "./address";

/**
 * Settings come from environment variables. Mailflare's Node runtime only copies the variables it knows into its env
 * object, so a plugin from its own repository reads `process.env` as well (core's env wins when it has the value).
 */
export const ENV_NAMES = [
	"APP_URL",
	"PORT",
	"DATABASE_URL",
	"INBOUND_WEBHOOK_SECRET",
	"CHANNELS_DOMAIN",
	"CHANNELS_MAILBOX",
	"CHANNELS_INBOUND_URL",
	"WHATSAPP_ACCESS_TOKEN",
	"WHATSAPP_APP_SECRET",
	"WHATSAPP_PHONE_NUMBER_ID",
	"WHATSAPP_VERIFY_TOKEN",
	"INSTAGRAM_ACCESS_TOKEN",
	"INSTAGRAM_APP_SECRET",
	"INSTAGRAM_VERIFY_TOKEN",
	"INSTAGRAM_ACCOUNT_ID",
	"FACEBOOK_APP_SECRET",
	"FACEBOOK_PAGE_ACCESS_TOKEN",
	"FACEBOOK_VERIFY_TOKEN",
	"TELEGRAM_BOT_TOKEN",
	"TELEGRAM_WEBHOOK_SECRET_TOKEN",
] as const;

export type EnvName = (typeof ENV_NAMES)[number];
export type EnvSource = Readonly<Record<string, unknown>> | undefined;

export function readSetting(env: EnvSource, name: EnvName): string | undefined {
	const fromCore = env?.[name];
	const value = typeof fromCore === "string" && fromCore.trim() ? fromCore : typeof process !== "undefined" ? process.env[name] : undefined;
	return value?.trim() || undefined;
}

/** What each channel needs before its adapter is built; a channel without all of them stays off. */
export const CHANNEL_REQUIREMENTS: Record<Channel, EnvName[]> = {
	whatsapp: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_VERIFY_TOKEN"],
	instagram: ["INSTAGRAM_ACCESS_TOKEN", "INSTAGRAM_APP_SECRET", "INSTAGRAM_VERIFY_TOKEN", "INSTAGRAM_ACCOUNT_ID"],
	messenger: ["FACEBOOK_APP_SECRET", "FACEBOOK_PAGE_ACCESS_TOKEN", "FACEBOOK_VERIFY_TOKEN"],
	telegram: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET_TOKEN"],
};

export type ChannelsConfig = {
	/** Synthetic addresses live under `<channel>.<domain>`. */
	domain: string;
	/** The Mailflare mailbox conversations are delivered to. */
	mailbox: string;
	inboundUrl: string;
	inboundSecret: string;
	databaseUrl?: string;
	enabled: Channel[];
};

export function missingSettings(env: EnvSource, channel: Channel): EnvName[] {
	return CHANNEL_REQUIREMENTS[channel].filter((name) => !readSetting(env, name));
}

/** The configuration, or the list of what is missing for the plugin to work at all. */
export function loadConfig(env: EnvSource): { config: ChannelsConfig; missing: [] } | { config: null; missing: EnvName[] } {
	const required: EnvName[] = ["CHANNELS_DOMAIN", "CHANNELS_MAILBOX", "INBOUND_WEBHOOK_SECRET"];
	const missing = required.filter((name) => !readSetting(env, name));
	if (missing.length) return { config: null, missing };
	const port = readSetting(env, "PORT") ?? "3000";
	return {
		missing: [],
		config: {
			domain: readSetting(env, "CHANNELS_DOMAIN")!.toLowerCase(),
			mailbox: readSetting(env, "CHANNELS_MAILBOX")!.toLowerCase(),
			// The plugin runs inside Mailflare: deliver to the same process, not through the public proxy.
			inboundUrl: readSetting(env, "CHANNELS_INBOUND_URL") ?? `http://127.0.0.1:${port}/api/inbound`,
			inboundSecret: readSetting(env, "INBOUND_WEBHOOK_SECRET")!,
			databaseUrl: readSetting(env, "DATABASE_URL"),
			enabled: (Object.keys(CHANNEL_REQUIREMENTS) as Channel[]).filter((channel) => isChannel(channel) && !missingSettings(env, channel).length),
		},
	};
}

import { Chat, type Adapter, type Attachment, type Message, type StateAdapter, type Thread } from "chat";
import { createInstagramAdapter } from "@chat-adapter/instagram";
import { createMessengerAdapter } from "@chat-adapter/messenger";
import { createTelegramAdapter } from "@chat-adapter/telegram";
import { createWhatsAppAdapter } from "@chat-adapter/whatsapp";
import { createMemoryState } from "@chat-adapter/state-memory";
import { createPostgresState } from "@chat-adapter/state-pg";
import { channelMessageId, conversationSubject, formatChannelAddress, isChannel, type Channel } from "./address";
import { readSetting, type ChannelsConfig, type EnvSource } from "./config";
import { deliverToMailflare } from "./inbound";
import { buildChatMail, type MimeAttachment } from "./mime";

/** Media larger than this stays on the platform; the mail says so instead of failing the whole message. */
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** Meta's customer service window: free-form messages only within 24 hours of the contact's last message. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Per conversation, in the Chat SDK state store (Postgres in production). */
export const stateKeys = {
	thread: (address: string) => `email-channels:thread:${address}`,
	lastMessageId: (address: string) => `email-channels:last-id:${address}`,
	lastInboundAt: (address: string) => `email-channels:last-inbound:${address}`,
	subject: (address: string) => `email-channels:subject:${address}`,
	sent: (key: string) => `email-channels:sent:${key}`,
};

export type Bot = { chat: Chat<Record<string, Adapter>>; state: StateAdapter; config: ChannelsConfig };

function buildAdapters(env: EnvSource, enabled: Channel[]): Record<string, Adapter> {
	const s = (name: Parameters<typeof readSetting>[1]) => readSetting(env, name)!;
	const adapters: Record<string, Adapter> = {};
	if (enabled.includes("whatsapp")) adapters.whatsapp = createWhatsAppAdapter({ accessToken: s("WHATSAPP_ACCESS_TOKEN"), appSecret: s("WHATSAPP_APP_SECRET"), phoneNumberId: s("WHATSAPP_PHONE_NUMBER_ID"), verifyToken: s("WHATSAPP_VERIFY_TOKEN") });
	if (enabled.includes("instagram")) adapters.instagram = createInstagramAdapter({ accessToken: s("INSTAGRAM_ACCESS_TOKEN"), appSecret: s("INSTAGRAM_APP_SECRET"), verifyToken: s("INSTAGRAM_VERIFY_TOKEN"), accountId: s("INSTAGRAM_ACCOUNT_ID") });
	if (enabled.includes("messenger")) adapters.messenger = createMessengerAdapter({ appSecret: s("FACEBOOK_APP_SECRET"), pageAccessToken: s("FACEBOOK_PAGE_ACCESS_TOKEN"), verifyToken: s("FACEBOOK_VERIFY_TOKEN") });
	// Webhook mode only: polling inside Mailflare would compete with the webhook and never stop.
	if (enabled.includes("telegram")) adapters.telegram = createTelegramAdapter({ botToken: s("TELEGRAM_BOT_TOKEN"), secretToken: s("TELEGRAM_WEBHOOK_SECRET_TOKEN"), mode: "webhook" });
	return adapters;
}

/** The channel of a Chat SDK thread id (`whatsapp:<phone id>:<user>`, `telegram:<chat>`, ...). */
export function threadChannel(threadId: string): Channel | null {
	const prefix = threadId.split(":")[0];
	return isChannel(prefix) ? prefix : null;
}

/** The contact part of a thread id: its last segment (a Telegram group keeps its negative chat id). */
export function threadContact(threadId: string): string {
	return threadId.split(":").at(-1) ?? "";
}

async function attachmentsOf(message: Message): Promise<{ files: MimeAttachment[]; skipped: string[] }> {
	const files: MimeAttachment[] = [];
	const skipped: string[] = [];
	for (const [index, attachment] of message.attachments.entries()) {
		const name = attachment.name || `${attachment.type}-${index + 1}${extensionFor(attachment)}`;
		try {
			const data = attachment.data ?? (attachment.fetchData ? await attachment.fetchData() : null);
			const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data ? new Uint8Array(data as ArrayBuffer) : null;
			if (!bytes || bytes.byteLength > MAX_ATTACHMENT_BYTES) { skipped.push(name); continue; }
			files.push({ filename: name, mimeType: attachment.mimeType ?? "application/octet-stream", data: bytes });
		} catch {
			skipped.push(name);
		}
	}
	return { files, skipped };
}

function extensionFor(attachment: Attachment): string {
	const subtype = attachment.mimeType?.split("/")[1]?.split(";")[0];
	return subtype && /^[a-z0-9.+-]{1,10}$/.test(subtype) ? `.${subtype.replace("+xml", "")}` : "";
}

/** One chat message into the hub mailbox, threaded after the previous message of the conversation. */
export async function deliverMessage(bot: Bot, thread: Thread, message: Message, fetcher: typeof fetch = fetch): Promise<void> {
	const channel = threadChannel(thread.id);
	if (!channel || message.author.isMe || message.author.isSystem) return;
	const { config, state } = bot;
	const address = formatChannelAddress(config.domain, { channel, userId: threadContact(thread.id) });
	const name = message.author.fullName || message.author.userName || threadContact(thread.id);
	const subject = (await state.get<string>(stateKeys.subject(address))) ?? conversationSubject(channel, name);
	const inReplyTo = await state.get<string>(stateKeys.lastMessageId(address));
	const messageId = channelMessageId(config.domain, channel, message.id);
	const { files, skipped } = await attachmentsOf(message);
	const notes = skipped.length ? `\n\n[${skipped.length} pièce(s) jointe(s) non récupérée(s) : ${skipped.join(", ")}]` : "";
	const text = (message.text?.trim() || (files.length ? "" : "[message sans texte]")) + notes;
	const raw = await buildChatMail({
		from: { name, address },
		to: config.mailbox,
		subject,
		messageId,
		inReplyTo,
		date: message.metadata.dateSent ?? new Date(),
		text,
		attachments: files,
		headers: { "X-Mailflare-Channel": channel },
	});
	await deliverToMailflare(
		{ url: config.inboundUrl, secret: config.inboundSecret },
		{ from: address, to: config.mailbox, raw, headers: { from: `${name} <${address}>`, to: config.mailbox, subject, "message-id": messageId, ...(inReplyTo ? { "in-reply-to": inReplyTo } : {}) } },
		fetcher,
	);
	await Promise.all([
		state.set(stateKeys.thread(address), thread.id),
		state.set(stateKeys.subject(address), subject),
		state.set(stateKeys.lastMessageId(address), messageId),
		state.set(stateKeys.lastInboundAt(address), Date.now()),
	]);
}

let current: { fingerprint: string; bot: Promise<Bot> } | null = null;

/** One Chat instance per process, rebuilt when the configuration changes. */
export function getBot(env: EnvSource, config: ChannelsConfig): Promise<Bot> {
	const fingerprint = JSON.stringify([config, ...config.enabled.flatMap((channel) => [channel, readSetting(env, channel === "telegram" ? "TELEGRAM_BOT_TOKEN" : channel === "whatsapp" ? "WHATSAPP_ACCESS_TOKEN" : channel === "instagram" ? "INSTAGRAM_ACCESS_TOKEN" : "FACEBOOK_PAGE_ACCESS_TOKEN")])]);
	if (current?.fingerprint === fingerprint) return current.bot;
	const bot = (async () => {
		const state = config.databaseUrl && /^postgres(ql)?:/.test(config.databaseUrl)
			? createPostgresState({ url: config.databaseUrl, keyPrefix: "mailflare-email-channels" })
			: createMemoryState();
		const chat = new Chat({ userName: "mailflare", adapters: buildAdapters(env, config.enabled), state, logger: "warn" });
		const result: Bot = { chat, state, config };
		const handler = async (thread: Thread, message: Message) => {
			try { await deliverMessage(result, thread, message); }
			catch (error) { console.error("[email-channels] could not deliver a chat message to Mailflare", error); throw error; }
		};
		chat.onDirectMessage(handler);
		chat.onNewMessage(handler);
		chat.onSubscribedMessage(handler);
		chat.onNewMention(handler);
		await chat.initialize();
		return result;
	})();
	current = { fingerprint, bot };
	bot.catch(() => { if (current?.bot === bot) current = null; });
	return bot;
}

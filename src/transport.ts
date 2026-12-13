import type { Adapter } from "chat";
import type { WhatsAppAdapter } from "@chat-adapter/whatsapp";
import type { InstagramAdapter } from "@chat-adapter/instagram";
import { channelMessageId, parseChannelAddress, type Channel } from "./address";
import { getBot, SERVICE_WINDOW_MS, stateKeys, type Bot } from "./bot";
import { loadConfig, type EnvSource } from "./config";
import { parseTemplateCommand, replyText } from "./reply";

/** What core hands a mail transport (Mailflare's OutboundProviderMessage). */
export type TransportMessage = {
	from: string;
	to: string[];
	cc?: string[];
	bcc?: string[];
	subject: string;
	html?: string;
	text?: string;
	headers?: Record<string, string>;
	attachments?: { filename: string; type: string; content: ArrayBuffer }[];
};

export class ChannelSendError extends Error {}

async function threadFor(bot: Bot, channel: Channel, userId: string, address: string): Promise<string> {
	const known = await bot.state.get<string>(stateKeys.thread(address));
	if (known) return known;
	const adapter = bot.chat.getAdapter(channel) as Adapter | undefined;
	if (!adapter?.openDM) throw new ChannelSendError(`${channel} cannot start a conversation`);
	return adapter.openDM(userId);
}

/**
 * Sends one message to one conversation. Free-form text and files within Meta's 24-hour window; a WhatsApp
 * `/template` command at any time; Instagram's HUMAN_AGENT tag (7 days) when the window is closed.
 */
export async function sendToConversation(env: EnvSource, address: string, input: { text: string; files?: { filename: string; mimeType?: string; data: ArrayBuffer }[] }, idempotencyKey?: string): Promise<{ messageId: string }> {
	const loaded = loadConfig(env);
	if (!loaded.config) throw new ChannelSendError(`Messaging channels are not configured (missing ${loaded.missing.join(", ")})`);
	const target = parseChannelAddress(loaded.config.domain, address);
	if (!target) throw new ChannelSendError(`${address} is not a messaging address`);
	if (!loaded.config.enabled.includes(target.channel)) throw new ChannelSendError(`${target.channel} is not configured on this installation`);
	const bot = await getBot(env, loaded.config);
	const bare = `${target.userId}@${target.channel}.${loaded.config.domain}`;
	if (idempotencyKey && !(await bot.state.setIfNotExists(stateKeys.sent(`${idempotencyKey}:${bare}`), true, 7 * SERVICE_WINDOW_MS))) {
		const last = await bot.state.get<string>(stateKeys.lastMessageId(bare));
		if (last) return { messageId: last };
	}
	const threadId = await threadFor(bot, target.channel, target.userId, bare);
	const lastInboundAt = await bot.state.get<number>(stateKeys.lastInboundAt(bare));
	const windowOpen = target.channel === "telegram" || (!!lastInboundAt && Date.now() - lastInboundAt < SERVICE_WINDOW_MS);
	const template = parseTemplateCommand(input.text);

	let sentId: string;
	if (template) {
		if (target.channel !== "whatsapp") throw new ChannelSendError("Templates exist only on WhatsApp");
		const whatsapp = bot.chat.getAdapter("whatsapp") as unknown as WhatsAppAdapter;
		const sent = await whatsapp.sendTemplate(threadId, {
			name: template.name,
			language: template.language,
			...(template.parameters.length ? { components: [{ type: "body", parameters: template.parameters.map((text) => ({ type: "text", text })) }] } : {}),
		} as never);
		sentId = sent.id;
	} else if (!input.text && !input.files?.length) {
		throw new ChannelSendError("The message is empty");
	} else if (!windowOpen && target.channel === "whatsapp") {
		throw new ChannelSendError("WhatsApp's 24-hour window is closed for this contact: only an approved template can be sent. Write `/template <name> [language] | param | ...` as the message.");
	} else if (!windowOpen && target.channel === "instagram") {
		const instagram = bot.chat.getAdapter("instagram") as unknown as InstagramAdapter;
		sentId = (await instagram.sendHumanAgentMessage(threadId, { markdown: input.text, files: input.files?.map((file) => ({ filename: file.filename, mimeType: file.mimeType, data: file.data })) })).id;
	} else if (!windowOpen && target.channel === "messenger") {
		throw new ChannelSendError("Messenger's 24-hour window is closed for this contact: wait for them to write again.");
	} else {
		const sent = await bot.chat.thread(threadId).post({ markdown: input.text, files: input.files?.map((file) => ({ filename: file.filename, mimeType: file.mimeType, data: file.data })) });
		sentId = sent.id;
	}
	const messageId = channelMessageId(loaded.config.domain, target.channel, sentId);
	await Promise.all([bot.state.set(stateKeys.thread(bare), threadId), bot.state.set(stateKeys.lastMessageId(bare), messageId)]);
	return { messageId };
}

/** The `email.transport.v1` service: claims mail whose recipients are all messaging addresses of this installation. */
export const emailTransport = {
	claims(env: EnvSource, recipients: string[]): boolean {
		const loaded = loadConfig(env);
		if (!loaded.config || !recipients.length) return false;
		const domain = loaded.config.domain;
		const ours = recipients.filter((recipient) => parseChannelAddress(domain, recipient));
		if (!ours.length) return false;
		if (ours.length !== recipients.length) throw new ChannelSendError("A message cannot go to messaging contacts and mail recipients at once: send them separately.");
		return true;
	},
	async send(env: EnvSource, message: TransportMessage, idempotencyKey?: string): Promise<{ messageId: string }> {
		const text = replyText({ text: message.text, html: message.html });
		const files = (message.attachments ?? []).map((attachment) => ({ filename: attachment.filename, mimeType: attachment.type, data: attachment.content }));
		let result: { messageId: string } | null = null;
		for (const recipient of [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])]) {
			result = await sendToConversation(env, recipient, { text, files }, idempotencyKey);
		}
		if (!result) throw new ChannelSendError("No recipient");
		return result;
	},
};

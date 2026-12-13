/**
 * A conversation contact is a synthetic mail address, `<user id>@<channel>.<CHANNELS_DOMAIN>`, so Mailflare threads,
 * searches and answers it like any other correspondent. Nothing ever sends real mail to these addresses: the
 * `email.transport.v1` service of this plugin claims them before a mail provider sees them.
 */

export const CHANNELS = ["whatsapp", "instagram", "messenger", "telegram"] as const;
export type Channel = (typeof CHANNELS)[number];

export const CHANNEL_LABELS: Record<Channel, string> = {
	whatsapp: "WhatsApp",
	instagram: "Instagram",
	messenger: "Messenger",
	telegram: "Telegram",
};

export type ChannelAddress = { channel: Channel; userId: string };

/** Platform user ids are digits (Telegram groups start with `-`), Instagram and Messenger scoped ids are digits too. */
const USER_ID = /^-?[0-9A-Za-z_.]{1,64}$/;

export function isChannel(value: string): value is Channel {
	return (CHANNELS as readonly string[]).includes(value);
}

/** `Jean <33612345678@whatsapp.chat.example.com>` or the bare address, lower-cased host. */
export function bareAddress(value: string): string {
	const match = value.match(/<([^>]+)>/);
	return (match ? match[1] : value).trim();
}

export function formatChannelAddress(domain: string, address: ChannelAddress): string {
	if (!USER_ID.test(address.userId)) throw new Error(`Invalid ${address.channel} user id`);
	return `${address.userId}@${address.channel}.${domain.toLowerCase()}`;
}

/** The channel and user an address names, or null when it is not one of this installation's channel addresses. */
export function parseChannelAddress(domain: string, value: string): ChannelAddress | null {
	const address = bareAddress(value);
	const at = address.lastIndexOf("@");
	if (at <= 0) return null;
	const local = address.slice(0, at);
	const host = address.slice(at + 1).toLowerCase();
	const suffix = `.${domain.toLowerCase()}`;
	if (!host.endsWith(suffix)) return null;
	const channel = host.slice(0, -suffix.length);
	if (!isChannel(channel) || !USER_ID.test(local)) return null;
	return { channel, userId: local };
}

/** RFC 5322 Message-ID for one platform message, stable so a webhook retry is the same mail. */
export function channelMessageId(domain: string, channel: Channel, platformMessageId: string): string {
	const safe = platformMessageId.replace(/[^0-9A-Za-z._=-]/g, (char) => `_${char.charCodeAt(0).toString(16)}`);
	return `<${channel}.${safe}@${domain.toLowerCase()}>`;
}

/** The fixed subject of a conversation's thread, for example "WhatsApp · Jean Dupont". */
export function conversationSubject(channel: Channel, name: string): string {
	return `${CHANNEL_LABELS[channel]} · ${name.replace(/[\r\n]+/g, " ").trim() || "?"}`;
}

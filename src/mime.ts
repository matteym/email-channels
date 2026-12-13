/**
 * The RFC 5322 mail a chat message becomes. Built only from the message itself (no clock, no random boundary), so a
 * webhook delivered twice produces the same bytes and Mailflare's content-hash dedupe stores it once.
 */

export type MimeAttachment = { filename: string; mimeType: string; data: Uint8Array };

export type ChatMail = {
	from: { name: string; address: string };
	to: string;
	subject: string;
	messageId: string;
	inReplyTo?: string | null;
	date: Date;
	text: string;
	attachments?: MimeAttachment[];
	/** Extra headers, for example X-Mailflare-Channel. */
	headers?: Record<string, string>;
};

const encoder = new TextEncoder();

function isAscii(value: string): boolean {
	return /^[\x20-\x7e]*$/.test(value);
}

function base64(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	return btoa(binary);
}

/** RFC 2047 encoded-word for a header value that is not plain ASCII. */
export function encodeHeaderValue(value: string): string {
	const clean = value.replace(/[\r\n]+/g, " ");
	return isAscii(clean) ? clean : `=?UTF-8?B?${base64(encoder.encode(clean))}?=`;
}

function displayName(name: string): string {
	const clean = name.replace(/[\r\n"\\]+/g, " ").trim();
	return isAscii(clean) ? `"${clean}"` : encodeHeaderValue(clean);
}

function wrap76(value: string): string {
	return value.replace(/.{1,76}/g, "$&\r\n");
}

async function boundaryFor(mail: ChatMail): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${mail.messageId}\n${mail.text}`));
	return `=_ec_${base64(new Uint8Array(digest)).replace(/[^0-9A-Za-z]/g, "").slice(0, 24)}`;
}

function textPart(text: string): string {
	return `Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(base64(encoder.encode(text)))}`;
}

function attachmentName(name: string): string {
	return name.replace(/[\r\n"\\/]+/g, "_").slice(0, 200) || "attachment";
}

export async function buildChatMail(mail: ChatMail): Promise<Uint8Array> {
	const headers = [
		`From: ${displayName(mail.from.name)} <${mail.from.address}>`,
		`To: <${mail.to}>`,
		`Subject: ${encodeHeaderValue(mail.subject)}`,
		`Date: ${mail.date.toUTCString().replace("GMT", "+0000")}`,
		`Message-ID: ${mail.messageId}`,
		...(mail.inReplyTo ? [`In-Reply-To: ${mail.inReplyTo}`, `References: ${mail.inReplyTo}`] : []),
		...Object.entries(mail.headers ?? {}).map(([name, value]) => `${name}: ${encodeHeaderValue(value)}`),
		"MIME-Version: 1.0",
	];
	const attachments = mail.attachments ?? [];
	if (!attachments.length) return encoder.encode(`${headers.join("\r\n")}\r\n${textPart(mail.text)}`);

	const boundary = await boundaryFor(mail);
	const parts = [
		textPart(mail.text),
		...attachments.map((attachment) => {
			const name = attachmentName(attachment.filename);
			return [
				`Content-Type: ${attachment.mimeType || "application/octet-stream"}; name="${name}"`,
				"Content-Transfer-Encoding: base64",
				`Content-Disposition: attachment; filename="${name}"`,
				"",
				wrap76(base64(attachment.data)),
			].join("\r\n");
		}),
	];
	const body = parts.map((part) => `--${boundary}\r\n${part}`).join("\r\n") + `\r\n--${boundary}--\r\n`;
	return encoder.encode(`${headers.join("\r\n")}\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${body}`);
}

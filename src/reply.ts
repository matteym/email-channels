/**
 * What part of an outgoing mail goes to the chat: the new text only. Mail replies carry the quoted conversation and
 * sometimes a signature block; a chat already shows the history, so both are dropped.
 */

const QUOTE_HEADERS = [
	/^On .{1,200} wrote:\s*$/i,
	/^Le .{1,200} a écrit\s*:\s*$/i,
	/^Am .{1,200} schrieb .{0,200}:\s*$/i,
	/^El .{1,200} escribió:\s*$/i,
	/^-{2,}\s*(Original Message|Message d'origine|Forwarded message|Message transféré)\s*-{2,}\s*$/i,
	/^_{5,}\s*$/,
	/^From: .+$/,
	/^De : .+$/,
];

export function htmlToText(html: string): string {
	return html
		.replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
		.replace(/<blockquote[^>]*>[\s\S]*?<\/blockquote>/gi, "")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
		.replace(/<li[^>]*>/gi, "- ")
		.replace(/<[^>]+>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
		.replace(/&amp;/g, "&");
}

/** The new text of a reply: before the first quote header or quoted line block, without a trailing `-- ` signature. */
export function replyText(input: { text?: string | null; html?: string | null }): string {
	const source = input.text?.trim() ? input.text : input.html ? htmlToText(input.html) : "";
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const kept: string[] = [];
	for (const line of lines) {
		if (line === "-- " || line === "--") break;
		if (QUOTE_HEADERS.some((pattern) => pattern.test(line.trim()))) break;
		if (/^\s*>/.test(line)) break;
		kept.push(line.trimEnd());
	}
	return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export type TemplateCommand = { name: string; language: string; parameters: string[] };

/**
 * `/template <name> [language] [| param | param ...]`: a WhatsApp template, the only way to write first or after the
 * 24-hour window. Example: `/template appointment_reminder fr | demain 14h`.
 */
export function parseTemplateCommand(text: string): TemplateCommand | null {
	const match = text.trim().match(/^\/template\s+([a-z0-9_]+)(?:\s+([A-Za-z]{2}(?:_[A-Za-z]{2})?))?\s*(?:\|(.*))?$/s);
	if (!match) return null;
	const parameters = match[3] ? match[3].split("|").map((value) => value.trim()).filter(Boolean) : [];
	return { name: match[1], language: match[2] ?? "fr", parameters };
}

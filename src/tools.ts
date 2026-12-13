import type { ToolEntry } from "@mailflare/plugin-sdk";
import { z } from "zod";
import { CHANNEL_LABELS, CHANNELS } from "./address";
import { loadConfig, missingSettings, type EnvSource } from "./config";
import { sendToConversation } from "./transport";

type ToolContext = { env: EnvSource };

/**
 * What the Assistant (and MCP keys with the `send` scope) gets. Reading a conversation needs no tool of ours: each one
 * is a mail thread in the hub mailbox, so the Assistant's own mail tools find and read it.
 */
export const channelTools: ToolEntry[] = [
	{
		name: "channels_status",
		description: "List the messaging channels (WhatsApp, Instagram, Messenger, Telegram) this installation can use, and the mailbox their conversations arrive in. Conversations are mail threads whose sender address ends with .<channel>.<domain>.",
		inputSchema: z.object({}),
		mcp: { scope: "read", readOnly: true, quiet: true },
		run: (async (context: ToolContext) => {
			const loaded = loadConfig(context.env);
			if (!loaded.config) return { configured: false, missing: loaded.missing };
			return {
				configured: true,
				mailbox: loaded.config.mailbox,
				addressFormat: `<contact id>@<channel>.${loaded.config.domain}`,
				channels: CHANNELS.map((channel) => ({ channel, name: CHANNEL_LABELS[channel], enabled: loaded.config.enabled.includes(channel), missing: missingSettings(context.env, channel) })),
				rules: "Free-form messages only within 24 hours of the contact's last message (Telegram: always). After that, WhatsApp needs an approved template (channels_send with `/template <name> [language] | param | ...`).",
			};
		}) as ToolEntry["run"],
	},
	{
		name: "channels_send",
		description: "Send a chat message straight to a WhatsApp, Instagram, Messenger or Telegram contact by their messaging address. Prefer answering a conversation like any mail (draft a reply to its thread, then send it): the answer is then kept in the thread. Use this tool only when no thread exists or the user asks for an immediate message. Plain short text, no mail greeting or signature. A WhatsApp template: text `/template <name> [language] | param | ...`.",
		inputSchema: z.object({
			address: z.string().trim().min(3).max(200).describe("The contact's messaging address, for example 33612345678@whatsapp.chat.example.com"),
			text: z.string().trim().min(1).max(4000),
		}),
		mcp: { scope: "send", destructive: false, idempotent: false, openWorld: true },
		run: (async (context: ToolContext, input: { address: string; text: string }) => {
			const { messageId } = await sendToConversation(context.env, input.address, { text: input.text });
			return { status: "sent", address: input.address, messageId };
		}) as ToolEntry["run"],
	},
];

# email-channels: messaging channels for Mailflare

A [Mailflare](https://github.com/hieunc229/mailflare) plugin (`kind: feature`, Mailflare >= 0.6.0) that puts
**WhatsApp, Instagram, Messenger and Telegram** conversations in a mailbox, as mail threads. People and the Assistant
answer them like mail. The platform plumbing (webhook verification, parsing, media, sending, WhatsApp templates) is the
[Vercel Chat SDK](https://github.com/vercel/chat)'s official adapters, on each platform's official API:
`@chat-adapter/whatsapp` (WhatsApp Business Cloud API), `@chat-adapter/instagram` (Instagram API with Instagram Login),
`@chat-adapter/messenger` (Messenger Platform), `@chat-adapter/telegram` (Bot API).

## How it works

- A contact is the address `<platform user id>@<channel>.<CHANNELS_DOMAIN>`, for example
  `33612345678@whatsapp.chat.example.com`.
- **Incoming**: the platform calls `https://<mailflare>/api/plugins/email-channels/<channel>`. The adapter verifies the
  call. The plugin builds a mail, threaded after the previous message of the conversation, and hands it to Mailflare's
  `/api/inbound` with the relay's signed contract (`INBOUND_WEBHOOK_SECRET`). The usual intake then runs: rules,
  notifications, auto-drafts.
- **Outgoing**: a reply sent from that mailbox, by a person or the Assistant, reaches the plugin's `email.transport.v1`
  service. It needs the small core hook from `0002-email-transport-service.patch` until Mailflare ships it. The plugin
  sends only the new text (quotes and signature dropped) and the attachments.
- **Meta's 24-hour window**: free-form messages are allowed only within 24 hours of the contact's last message. After
  that:
  - **WhatsApp** needs an approved template. Write `/template <name> [language] | param | ...` as the message; this is
    the only paid case.
  - **Instagram** uses the `HUMAN_AGENT` tag, which allows 7 days.
  - **Messenger** waits for the contact to write again.
  - **Telegram** has no window.
- **Assistant and MCP tools**:
  - `channels_status`;
  - `channels_send`, for a contact with no thread yet.

## Configuration (environment variables)

| Variable | Purpose |
| --- | --- |
| `CHANNELS_DOMAIN` | Domain of the synthetic addresses, for example `chat.example.com` (no MX needed) |
| `CHANNELS_MAILBOX` | Mailflare mailbox the conversations arrive in |
| `INBOUND_WEBHOOK_SECRET` | Mailflare's own (already set for the Cloudflare relay) |
| `CHANNELS_INBOUND_URL` | Optional, default `http://127.0.0.1:$PORT/api/inbound` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET_TOKEN` | Telegram. Then `POST /api/plugins/email-channels/setup/telegram` (primary admin) registers the webhook |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` | WhatsApp Cloud API |
| `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_VERIFY_TOKEN`, `INSTAGRAM_ACCOUNT_ID` | Instagram |
| `FACEBOOK_APP_SECRET`, `FACEBOOK_PAGE_ACCESS_TOKEN`, `FACEBOOK_VERIFY_TOKEN` | Messenger |

A channel is on when all of its variables are set. Admin → System shows what is missing. The Chat SDK state
(deduplication, conversation threading) is kept in Postgres when `DATABASE_URL` is Postgres, and in memory otherwise.

Tip: put `CHANNELS_MAILBOX` under its own account with spam protection off. Chat messages carry no SPF/DKIM, and the
mailbox can be shared with the people who answer.

## Install

In `mailflare.config.json`: `"matteym/email-channels": "1.0.0"`, then rebuild. The Docker build downloads tag `v1.0.0`.

## Development

`npm test` (Node 22, `tsx`): pure helpers, the v2 signature against a vector from Mailflare's own
`signInboundV2`, and a Telegram round trip through the real adapter with the network stubbed.

License: AGPL-3.0-only, like Mailflare.

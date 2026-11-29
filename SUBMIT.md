# Gloz: submission

## DoraHacks fields, ready to paste

The form opens after signing in to DoraHacks, so these follow the fields a DoraHacks build usually asks for; check each against the form when you open it.

| Field | Paste this |
|---|---|
| Build name | Gloz |
| Tagline | The one message that matters, answered from your Even G2 with one tap. |
| Category / track | 01 Messaging & News (main), 04 AI Assistants & Work (second), Best Telegram integration |
| GitHub | https://github.com/drexthealpha/gloz |
| Website / live demo | https://drexthealpha.github.io/gloz/ |
| Demo video | https://drexthealpha.github.io/gloz/gloz-demo.mp4 |
| Packaged build (.ehpk) | https://github.com/drexthealpha/gloz/releases/latest/download/gloz.ehpk |
| Server status | https://stats.uptimerobot.com/ycGWGNrabN |
| Is this an AI agent? | No: an app for the glasses; AI (Claude) drafts replies, and nothing is sent without the wearer's tap or word. |
| Description | The short description below, as it is. |
| Feature requests | The five below, as they are. |
| Team | drexthealpha (1 person) |

## Short description

**The problem.** The one message that matters arrives while you are in a meeting, walking or driving. Today that means taking out the phone, finding the chat, reading, typing and sending.

**Who it is for.** People whose work runs in Telegram, Slack or Discord chats, first of all the executive who wears G2 all day, and who need to answer the one message that matters without taking out the phone.

**How it works.** Only the chats you pick reach your Even G2. A new message arrives on the lens with its reply already drafted by AI, in the sender's language: a top line with who wrote and the start of the message (a long one, over 280 characters, starts with one sentence of what it wants), and the reply under it. Swipe up reads the whole message, line by line. The most pressing message comes first. One tap on the glasses or the R1 ring sends it, with 2 seconds to take it back; double tap shows another of three drafts; swipe skips. Hold and say a few words to have the reply rewritten, or say "send", "another" (the next draft), "next" or "skip" (the next message) or "undo"; "say yes, 3pm" writes and sends in one go; with Hands-free on, no touch is needed at all. Every lens line and every draft is at most 12 words. Ten minutes before your next Google Calendar meeting, a card shows who and when with a short brief from three sources (the first line of the event, what that person last wrote, read again from the chat service, and the subject of their latest mail when Gmail is connected), and "On my way." ready to send in the chat where that person last wrote. Once a day (8:00 by default, GLOZ_DIGEST_HOUR), a digest shows each Telegram channel and community you follow that has new posts, one card each ("Telegram digest 1/3"): how many, and the start of the newest; no AI, nothing stored, a tap moves on. Keys and AI calls stay on your own Gloz server; the glasses app only talks to it, and message text is not stored after you reply.

**Track.** Main: 01 Messaging & News (Telegram, Slack, Discord). Second: 04 AI Assistants & Work (Google Calendar: the meeting card, and moving a meeting by voice, in the same flow). Also enters Best Telegram integration: your Telegram account (every chat you pick), a bot, the channels and communities you follow (the daily digest), and a Mini App: the bot's menu button opens Gloz's setup page inside Telegram (tested: https://github.com/drexthealpha/gloz/blob/main/test/miniapp.test.mjs; it needs a bot and an https server address, so the public server, which runs no bot, does not show it).

**Links.** Repository: https://github.com/drexthealpha/gloz. Live demo: https://drexthealpha.github.io/gloz/. Demo video: https://drexthealpha.github.io/gloz/gloz-demo.mp4. Packaged build: [the latest gloz.ehpk](https://github.com/drexthealpha/gloz/releases/latest/download/gloz.ehpk).

## Feature requests (things the APIs we used were missing)

1. **Telegram: a read-only token for chosen chats of a user account.** Reading your own chats today needs a full account session (an API id, a hash and a login code). A scoped, revocable token for a few picked chats would let a glasses app read only those.
2. **Telegram Bot API: read receipts.** A bot cannot see or set whether a message was read, so a reply sent from the glasses leaves the chat unread on the phone.
3. **Slack: a visible "sent from a device or assistant" mark.** Message metadata carries who wrote a reply (Gloz uses it), but no Slack client shows it; a standard field the clients display would make AI-drafted replies plain to readers.
4. **Discord: direct messages with the user's consent.** Bots can only read and reply in servers, so Gloz cannot show or answer a Discord direct message. An OAuth scope a user grants for their own DMs would close that gap.
5. **Discord: post a reply as the user who approved it.** A bot can only post under its own name, so a reply sent from the glasses shows as the bot, and Gloz has to write "from <name> via G2" into it. A consented "on behalf of" post would show the reply as the person's own.

Owner: drexthealpha · reviewed 2026-11-29

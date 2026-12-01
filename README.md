# Lead Capture & AI Follow-up

**Problem:** A small studio’s web form leads sit in the inbox. Replies are late or uneven, and fully automatic AI mail is a trust risk.

**Solution:** n8n saves each lead to Google Sheets, Gemini drafts a short reply (Hot / Warm / Cold), and the owner taps **Send** or **Don't send** in Telegram before Gmail goes out.

**Result:** Fictional demo business Northwind Studio. Live path proven: form → sheet → draft → Telegram approval → one mail on Send, nothing on Don't send or timeout. Automated tests cover validation, dedupe, draft parse, approval decisions, error alert, and the daily count. No real customer data; secrets stay out of the repo.

![Telegram approval: draft, sheet link, Send / Don't send](docs/telegram-approval.png)

## How it fits

```mermaid
flowchart LR
  form[Website form] --> check[Validate]
  check --> sheet[Google Sheet]
  sheet --> draft[Gemini draft]
  draft --> owner[Telegram approval]
  owner -->|Send| mail[Gmail]
  owner -->|Don't send or timeout| stop[Nothing sent]
  mail --> owner
  check -.->|bad input| reject[400, nothing saved]
  draft -.->|AI down| fallback[Fixed reply, category unknown]
  mail -.->|send fails| alarm[Error workflow]
  alarm --> owner
```

A bad post returns 400 and writes nothing. A new lead asks Gemini for a category and a short reply, appends a row including that reply, then returns 200 before the owner is asked. The reply is not part of the HTTP response. A repeat inside 24 hours updates the row, does not replace the reply, and does not send mail. With `replyMode` set to `approve`, the owner is asked on Telegram and only Send uses Gmail. If the chat id is still `PASTE_TELEGRAM_CHAT_ID`, nothing is asked and nothing is mailed, and the row stays at `awaiting_approval`. `auto` sends immediately. If Gmail does not accept the send, the row stays at `reply_failed` and the error workflow carries the alert. If approval times out, the row stays at `awaiting_approval` and the draft stays in `reply` so you can copy it and send it by hand. Once an hour the workflow looks at the clock. At `summaryHour` it counts the last 24 hours and the open approval total. While the chat id is the placeholder, that message is not sent. The template sheet id is still `PASTE_SHEET_ID`.

## Sheet

One tab, `Leads`. Row 1 is the header in `templates/leads.csv`. Import that file, or paste the header into a new sheet. Do not rename the columns.

| Column | What it holds |
| --- | --- |
| received_at | When the form arrived, ISO time |
| name | Required |
| email | Required |
| phone | Optional |
| source | Which form or page, optional |
| message | Required |
| ai_category | Hot, Warm, Cold, or unknown |
| ai_reason | One line from the model |
| reply | The draft, and later the text that was sent. A repeat inside 24 hours does not replace it |
| reply_sent_at | Filled only after Gmail accepts the send |
| owner_notified_at | Filled when the owner has been asked |
| status | `received`, `awaiting_approval`, `replied`, `reply_failed`, or `not_sent`. A new row starts as `received` |
| decided_at | Filled when the row becomes `replied`, `not_sent`, or `reply_failed` |

## Workflows

`n8n/lead-capture-followup.json` is the template and stays off until its sheet id is real. `n8n/lead-capture-error.json` is the separate alert. After import, open the lead workflow settings and choose Lead Capture Error as its error workflow. Two doors share one check: `POST /webhook/lead`, and the demo form at `/form/lead-demo`. Rejected input returns 400. A new lead is classified, written to the `Leads` tab, then returns 200. The same email inside the dedupe window updates the newest matching row, leaves `received_at`, the old category, and the reply as they were, and does not draft or send a second reply. Config is not part of the response. Connect the demo Google account on Read leads, Update row, Append row, Read the new row, Record the outcome, and Read the day. Connect the demo Gmail account on Send the reply, and the Telegram bot on Ask the owner, Tell the owner, Tell the developer, and Tell the count.

## Setup

1. Create a Google Sheet and put the header from `templates/leads.csv` on row 1 of a tab named `Leads`.
2. Run `n8n.cmd start` and open http://localhost:5678. Import `n8n/lead-capture-followup.json` and `n8n/lead-capture-error.json`. In the lead workflow settings, select Lead Capture Error.
3. Turn the workflow on only after the sheet id in Config is real and the demo Google account is connected on Read leads, Update row, and Append row. The demo form is `/form/lead-demo`. A website posts JSON to `/webhook/lead` with `name`, `email`, and `message`. `phone` and `source` are optional. Leave `company_website` empty.
4. Open Config. Set the business name, tone, and signature. Replace `PASTE_SHEET_ID` with the id between `/d/` and `/edit`. Replace `PASTE_TELEGRAM_CHAT_ID` in both this Config and the error workflow Config before mail and Telegram exist. Leave `replyMode` as `approve`. `summaryHour` is 9, in the local time of the machine running n8n.

## Checks

Run `node --test test/validate-lead.test.js test/choose-row.test.js test/read-draft.test.js test/approval.test.js test/report-failure.test.js test/daily-count.test.js` for the input rules, the 24 hour choice, the draft parser, the send decision, the error alert, and the daily count.

Against a running n8n, `node test/webhook-lead.js` checks the live door. Bad input returns 400. While the sheet id is still the placeholder, a valid lead returns 500 and does not say thanks.

### How we tested live

With the bot, chat id, and Cloudflare tunnel open: **Send** mailed once and set `replied`; **Don't send** set `not_sent` with no mail; a second **Send** on the same row still produced one mail; timeout left `awaiting_approval` and no mail; Gmail credential removed on purpose produced `reply_failed` plus a Telegram developer alert naming the lead, then the credential was restored. Long and Turkish messages were accepted. Gemini slow/down showed `unknown` plus the fixed English reply. Approval buttons open a browser tab (n8n 1.115); after a tunnel restart old buttons die.

## Decisions

Settings live only in Config: business name, reply tone, signature, owner Telegram chat id, spreadsheet id, dedupe window, reply mode, approval time limit, and the daily hour. The demo waits 24 hours before treating the same email as a new lead. That window is measured from the row's original `received_at`. A repeat visit updates the row and does not start the 24 hours over. A second tap on Send must not send a second mail. If Gemini fails or returns junk, a fixed reply goes out and `ai_category` is `unknown`. The draft is stored in `reply`.

Telegram approval buttons open a signed https link. Telegram's servers do not call localhost, and a phone cannot open this computer's localhost. The demo uses a free Cloudflare quick tunnel. Put the Windows binary at `tools/cloudflared.exe` (gitignored). Run `tools\cloudflared.exe tunnel --url http://localhost:5678`, copy the `https://….trycloudflare.com` address, then start n8n with `WEBHOOK_URL` set to that address. No Cloudflare account. The address changes each time the tunnel starts. Keep the tunnel open only for the approval demo. The tunnel is not required for the sheet or the draft.

The clock wakes the count at the start of every hour. The message is sent only when that hour equals `summaryHour` on the machine running n8n. The demo hour is 9. The count covers the last 24 hours: new leads by `received_at` with Hot / Warm / Cold / Unknown, sent by `reply_sent_at`, not sent and failed by `decided_at`, plus how many rows are still awaiting approval right now. It is not a dashboard. The form tells the visitor the message is used only to reply, and that a deletion request goes to privacy@northwind.example. A real business replaces that address.

## Known limits

- Mail and Telegram go out only while the machine running n8n is on. Stopping n8n mid-run marks the execution crashed; n8n may call that an out-of-memory error. The error workflow no longer Telegram-alerts on that crash type.
- If the sheet cannot be read or written, the caller gets 500 and a short sentence. The internal error stays in the n8n execution.
- `received_at` must stay plain text. A date-formatted cell can be misread, and a repeat visit then looks new.
- The email check is the shape of the address, not the inbox. Letters outside plain English in the address are rejected. The message itself can be any language.
- The node calls `models/gemini-3.5-flash`. A new free key cannot use the older flash model. Without a Gemini credential, every new row is saved as `unknown` and the fixed reply is English.
- HubSpot, WhatsApp, a dashboard, and a multi-language editor are out of this version.
- While the chat id is still `PASTE_TELEGRAM_CHAT_ID`, a new lead is saved and left at `awaiting_approval`, and the error alert and the daily count are composed but not sent. Live approval needs the bot, the chat id, and the Cloudflare tunnel above.
- While the Cloudflare tunnel is open, the form and webhook are reachable from the internet. Spam can fill the sheet and burn the Gemini quota. Keep the tunnel open only for the approval demo.
- Each time the tunnel restarts, its address changes. Pending Send / Don't send buttons still point at the old address and will not work. Start a fresh approval after a new tunnel.
- On n8n 1.115 the approval buttons are https links, so Telegram opens a browser tab. In-chat one-tap approval needs a newer n8n build. Closing the tab after the click is enough.
- If approval times out, the row stays at `awaiting_approval`. The draft remains in `reply`. Copy it and send it by hand if you still want to reply. There is no second approval system.

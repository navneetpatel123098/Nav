# Nav — Instant Link, Text & File Board

Share links, unlimited-word text/SMS messages, and files across devices without logging in or saving phone numbers.

## Features
- **No Login Required to Send or Receive:** Anyone can publish drops and copy links/text or download files immediately.
- **Mandatory Title:** Every drop requires a title so everyone knows who sent it and what it is about.
- **Unlimited Words & File Support:** Send links, massive multi-thousand-word text messages, and files (default up to 500 MB) — or combine all three in one drop.
- **3 Visibility & Access Categories:**
  - **Public (Green):** Anyone can view, copy, download, and delete.
  - **Protected (Yellow):** Password required on creation. Anyone can view, copy, and download; entering the item's password (or Admin login) is required to delete.
  - **Private (Red):** Password required on creation. Content, links, and attachments remain locked — only people who enter the item's password can open, view, copy, or download it.
- **Admin Mode (`/admin`):** Open `/admin` in the URL (hidden from the public `/` header) to sign in as Admin and delete **any** item (`Public`, `Protected`, or `Private`) without needing the item's password. **Admin cannot view Private items' content** without knowing the Private item's password.
- **Real-Time Live Sync:** Connected browsers update automatically via Server-Sent Events (SSE).

## Quick Start
```bash
npm install
npm start
```
Then open `http://localhost:4000` (configured via `.env`) or the LAN URL printed in the console.

## Configuration
Copy `.env.example` to `.env` to customize:
- `PORT` — Server port (default: `3000`, set to `4000` in local `.env`)
- `ADMIN_PASSWORD` — Initial Admin password on first boot (default: `admin123`, changeable anytime inside Admin Settings)
- `MAX_FILE_SIZE_MB` — Maximum upload file size in MB (default: `500`)
- `SITE_URL` — Public site origin for `/robots.txt` and `/sitemap.xml` when hosted live
- `GOOGLE_SITE_VERIFICATION` — Verification code from Google Search Console HTML tag method

## Running Tests
```bash
npm test
```

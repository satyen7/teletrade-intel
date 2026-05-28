# TeleTrade Intel

Telegram trading channel monitor → Google Sheets pipeline → Claude-powered daily brief.

## Structure

```
teletrade-intel/
├── dashboard/
│   └── TelegramTradingSystem_v3.jsx   # React dashboard (Claude artifact / Vite)
└── bot/
    ├── server.js          # Express webhook server
    ├── package.json
    ├── .env.example       # Required environment variables
    └── railway.toml       # One-click Railway deployment config
```

## How it works

1. **Bot server** (`bot/`) listens for Telegram channel messages via webhook and appends each message to a Google Sheet (Timestamp, Channel, Text, Signal detection).
2. **Dashboard** (`dashboard/`) fetches the sheet as CSV, sends messages to Claude for analysis, and renders a daily brief with sentiment, signals, themes, and risk factors.

## Quick start — bot

```bash
cd bot
npm install
cp .env.example .env   # fill in your tokens
node server.js
```

See `.env.example` for required variables: `TELEGRAM_BOT_TOKEN`, `GOOGLE_SHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_KEY`, `WEBHOOK_URL`.

## Quick start — dashboard

The JSX component is designed to run as a Claude.ai artifact or inside any Vite/React project with `recharts` installed.

```bash
npm install recharts
```

Import and render `<App />` from `dashboard/TelegramTradingSystem_v3.jsx`. The dashboard requires a Claude API key (called directly from the browser) and optionally a Google Sheet ID for live data.

## Deployment (Railway)

1. Push this repo to GitHub.
2. Go to [railway.app](https://railway.app) → New Project → Deploy from GitHub → select `teletrade-intel`.
3. Set root directory to `bot/`.
4. Add environment variables from `bot/.env.example`.
5. Once live, call `POST /setup-webhook` to register the Telegram webhook.

---

> Not financial advice.

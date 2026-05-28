/**
 * TeleTrade Intel Bot — Phase 2 Automation Server
 * Listens for Telegram channel messages → writes to Google Sheets
 * Optionally triggers daily Claude analysis at scheduled time
 */

import "dotenv/config";
import express from "express";
import { google } from "googleapis";
import { readFileSync } from "fs";

const app  = express();
app.use(express.json());

// ─── Config ──────────────────────────────────────────────────────────────────
const {
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHANNEL_IDS = "",
  GOOGLE_SHEET_ID,
  GOOGLE_SERVICE_ACCOUNT_KEY = "./google-credentials.json",
  ANTHROPIC_API_KEY,
  PORT = 3000,
  WEBHOOK_URL,
} = process.env;

const ALLOWED_CHANNELS = TELEGRAM_CHANNEL_IDS
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

// ─── Google Sheets client ─────────────────────────────────────────────────────
function getSheetsClient() {
  const credentials = JSON.parse(readFileSync(GOOGLE_SERVICE_ACCOUNT_KEY, "utf8"));
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return google.sheets({ version: "v4", auth });
}

async function ensureSheetHeaders(sheets) {
  const headers = [
    "Timestamp", "Date", "Time", "Channel", "Channel ID",
    "Message ID", "Text", "Has Signal", "Asset", "Direction"
  ];
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: "Messages!A1:J1",
    });
    if (!res.data.values?.length) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: GOOGLE_SHEET_ID,
        range: "Messages!A1",
        valueInputOption: "RAW",
        requestBody: { values: [headers] },
      });
      console.log("✓ Sheet headers initialized");
    }
  } catch (e) {
    // Sheet tab might not exist — create it
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: GOOGLE_SHEET_ID,
      requestBody: {
        requests: [{ addSheet: { properties: { title: "Messages" } } }],
      },
    });
    await sheets.spreadsheets.values.update({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: "Messages!A1",
      valueInputOption: "RAW",
      requestBody: { values: [headers] },
    });
    console.log("✓ Messages sheet created with headers");
  }
}

async function appendMessageToSheet(sheets, msg, channelName) {
  const now  = new Date(msg.date * 1000);
  const text = extractText(msg);
  if (!text) return;

  const hasSignal = detectSignal(text);
  const { asset, direction } = hasSignal ? extractSignalInfo(text) : { asset: "", direction: "" };

  const row = [
    now.toISOString(),
    now.toLocaleDateString("en-US"),
    now.toLocaleTimeString("en-US"),
    channelName,
    String(msg.chat?.id || ""),
    String(msg.message_id || ""),
    text.slice(0, 500),          // truncate very long messages
    hasSignal ? "YES" : "NO",
    asset,
    direction,
  ];

  await sheets.spreadsheets.values.append({
    spreadsheetId: GOOGLE_SHEET_ID,
    range: "Messages!A:J",
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [row] },
  });
}

// ─── Text helpers ─────────────────────────────────────────────────────────────
function extractText(msg) {
  if (!msg) return "";
  if (typeof msg.text === "string") return msg.text;
  if (typeof msg.caption === "string") return msg.caption;
  if (Array.isArray(msg.text)) return msg.text.map(e => (typeof e === "string" ? e : e?.text || "")).join("");
  return "";
}

const SIGNAL_PATTERNS = [
  /\b(BUY|SELL|LONG|SHORT|ENTRY|TP\d?|SL|STOP)\b/i,
  /\b(bullish|bearish|signal|alert|trade)\b/i,
  /\d+\.\d{2,5}/,    // price-like number
  /[📈📉🚀⚠️🔔💰]/,
];

function detectSignal(text) {
  return SIGNAL_PATTERNS.some(p => p.test(text));
}

function extractSignalInfo(text) {
  const assetMatch   = text.match(/\b([A-Z]{2,5}\/[A-Z]{2,5}|BTC|ETH|SOL|NVDA|NASDAQ|GOLD|XAU\/USD|EUR\/USD|GBP\/USD|SPY|QQQ)\b/i);
  const dirMatch     = text.match(/\b(BUY|SELL|LONG|SHORT)\b/i);
  return {
    asset:     assetMatch  ? assetMatch[1].toUpperCase()  : "",
    direction: dirMatch    ? dirMatch[1].toUpperCase()    : "",
  };
}

// ─── Daily digest (optional) ──────────────────────────────────────────────────
async function generateDailyDigest() {
  if (!ANTHROPIC_API_KEY || !GOOGLE_SHEET_ID) return;

  console.log("⚡ Generating daily digest…");
  const sheets   = getSheetsClient();
  const today    = new Date().toLocaleDateString("en-US");

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: GOOGLE_SHEET_ID,
    range: "Messages!A:J",
  });

  const rows  = res.data.values || [];
  const header = rows[0] || [];
  const dateIdx = header.indexOf("Date");
  const textIdx = header.indexOf("Text");
  const chanIdx = header.indexOf("Channel");

  const todayMsgs = rows.slice(1)
    .filter(r => r[dateIdx] === today)
    .map(r => `[${r[chanIdx] || "Unknown"}] ${r[textIdx] || ""}`)
    .filter(Boolean);

  if (!todayMsgs.length) { console.log("No messages today to digest"); return; }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 1000,
      messages: [{
        role: "user",
        content: `Analyze these trading channel messages from today and return ONLY valid JSON:
{
  "overallSentiment": "BULLISH|BEARISH|NEUTRAL|CAUTIOUS",
  "summary": "2-3 sentence summary",
  "recommendation": "1-2 sentence recommendation",
  "topSignals": [{"asset":"","direction":"BUY|SELL|HOLD","summary":""}],
  "keyThemes": ["theme1","theme2"],
  "risks": ["risk1","risk2"]
}

Messages:
${todayMsgs.slice(0, 60).join("\n\n")}`
      }]
    }),
  });

  const data    = await response.json();
  const rawText = data.content?.find(b => b.type === "text")?.text || "{}";
  const digest  = JSON.parse(rawText.replace(/```json|```/g, "").trim());

  // Write digest to a Digest tab
  try {
    await sheets.spreadsheets.values.append({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: "Digest!A:F",
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [[
          new Date().toISOString(),
          today,
          digest.overallSentiment,
          digest.recommendation,
          digest.summary,
          JSON.stringify(digest.topSignals),
        ]],
      },
    });
    console.log(`✓ Daily digest written for ${today}`);
  } catch {
    // Create Digest sheet first
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: GOOGLE_SHEET_ID,
      requestBody: { requests: [{ addSheet: { properties: { title: "Digest" } } }] },
    });
    // retry
    await sheets.spreadsheets.values.append({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: "Digest!A:F",
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[new Date().toISOString(), today, digest.overallSentiment, digest.recommendation, digest.summary, JSON.stringify(digest.topSignals)]] },
    });
  }
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health check
app.get("/", (req, res) => {
  res.json({
    status: "running",
    service: "TeleTrade Intel Bot",
    version: "2.0.0",
    channels: ALLOWED_CHANNELS.length,
    sheet: GOOGLE_SHEET_ID ? "connected" : "not configured",
    time: new Date().toISOString(),
  });
});

// Telegram webhook endpoint
app.post(`/webhook/${TELEGRAM_BOT_TOKEN}`, async (req, res) => {
  res.sendStatus(200); // always respond fast to Telegram

  try {
    const update = req.body;

    // Handle channel posts
    const msg = update.channel_post || update.message;
    if (!msg) return;

    const chatId = String(msg.chat?.id || "");

    // Filter to only our tracked channels (empty = allow all)
    if (ALLOWED_CHANNELS.length && !ALLOWED_CHANNELS.includes(chatId)) return;

    const channelName = msg.chat?.title || msg.chat?.username || chatId;
    const text = extractText(msg);
    if (!text || text.length < 10) return;

    console.log(`📨 [${channelName}] ${text.slice(0, 80)}…`);

    const sheets = getSheetsClient();
    await ensureSheetHeaders(sheets);
    await appendMessageToSheet(sheets, msg, channelName);

  } catch (err) {
    console.error("Webhook error:", err.message);
  }
});

// Manual trigger for daily digest
app.post("/digest", async (req, res) => {
  try {
    await generateDailyDigest();
    res.json({ ok: true, message: "Digest generated" });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Register webhook with Telegram
app.post("/setup-webhook", async (req, res) => {
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook`;
    const webhookUrl = `${WEBHOOK_URL}/webhook/${TELEGRAM_BOT_TOKEN}`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: webhookUrl, allowed_updates: ["channel_post", "message"] }),
    });
    const data = await r.json();
    res.json({ ok: data.ok, webhookUrl, telegram: data });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🚀 TeleTrade Intel Bot running on port ${PORT}`);
  console.log(`   Webhook: POST /webhook/${TELEGRAM_BOT_TOKEN ? "[token]" : "NOT SET"}`);
  console.log(`   Health:  GET  /`);
  console.log(`   Digest:  POST /digest`);
  console.log(`   Sheet:   ${GOOGLE_SHEET_ID || "NOT SET"}`);
  console.log(`   Channels: ${ALLOWED_CHANNELS.length ? ALLOWED_CHANNELS.join(", ") : "all (no filter)"}\n`);
});

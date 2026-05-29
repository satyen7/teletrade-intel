"""
TeleTrade Intel — Telethon + API Server Edition
- Telethon listener: monitors public Telegram channels → writes to Google Sheets
- FastAPI server: serves sheet data to the dashboard with CORS headers
"""

import asyncio
import os
import re
import logging
import json
from datetime import datetime, timezone, timedelta
from threading import Thread

from dotenv import load_dotenv
from telethon import TelegramClient, events
import gspread
from google.oauth2.service_account import Credentials
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
import uvicorn

load_dotenv()
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("teletrade")

# ─── Config ───────────────────────────────────────────────────────────────────
API_ID       = int(os.getenv("TELEGRAM_API_ID", "0"))
API_HASH     = os.getenv("TELEGRAM_API_HASH", "")
PHONE        = os.getenv("TELEGRAM_PHONE", "")
SESSION_NAME = os.getenv("SESSION_NAME", "teletrade")
SHEET_ID     = os.getenv("GOOGLE_SHEET_ID", "")
CREDS_FILE   = os.getenv("GOOGLE_CREDENTIALS_FILE", "./google-credentials.json")
RAW_CHANNELS = os.getenv("TELEGRAM_CHANNELS", "")
PORT         = int(os.getenv("PORT", "8000"))
# Comma-separated allowed origins, e.g. https://claude.ai,https://yourdomain.com
ALLOWED_ORIGINS = os.getenv("ALLOWED_ORIGINS", "*").split(",")

CHANNELS = [c.strip().lstrip("@") for c in RAW_CHANNELS.split(",") if c.strip()]

# Signal detection
SIGNAL_RE    = re.compile(r"\b(BUY|SELL|LONG|SHORT|ENTRY|TP\d?|SL|STOP|TARGET)\b|\b(bullish|bearish|signal|alert|breakout|resistance|support)\b|[📈📉🚀⚠️🔔💰🎯]|\d{3,6}\.\d{2,4}", re.IGNORECASE)
ASSET_RE     = re.compile(r"\b(BTC|ETH|SOL|XRP|BNB|NVDA|AAPL|SPY|QQQ|NASDAQ|GOLD|XAU/USD|EUR/USD|GBP/USD|USD/JPY|AUD/USD|NZD/USD|USD/CAD)\b", re.IGNORECASE)
DIRECTION_RE = re.compile(r"\b(BUY|SELL|LONG|SHORT)\b", re.IGNORECASE)

SHEET_SCOPES = ["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/drive"]
HEADERS      = ["Timestamp","Date","Time","Channel","Channel Username","Message ID","Text","Has Signal","Asset","Direction","Word Count"]

# ─── Shared state (in-memory cache) ───────────────────────────────────────────
_sheet_ws    = None   # gspread worksheet handle
_msg_cache   = []     # recent messages cached in memory
_cache_time  = None   # when cache was last refreshed

# ─── Google Sheets helpers ─────────────────────────────────────────────────────
def get_sheet():
    global _sheet_ws
    creds      = Credentials.from_service_account_file(CREDS_FILE, scopes=SHEET_SCOPES)
    gc         = gspread.authorize(creds)
    sh         = gc.open_by_key(SHEET_ID)
    try:
        ws = sh.worksheet("Messages")
    except gspread.WorksheetNotFound:
        ws = sh.add_worksheet(title="Messages", rows=10000, cols=len(HEADERS))
        ws.append_row(HEADERS)
        log.info("✓ Created Messages sheet with headers")
    if not ws.cell(1, 1).value:
        ws.insert_row(HEADERS, 1)
    _sheet_ws = ws
    return ws

def read_messages(hours: int = 24, limit: int = 200) -> list[dict]:
    """Read recent messages from sheet, with in-memory cache (5 min TTL)."""
    global _msg_cache, _cache_time
    now = datetime.now(timezone.utc)

    # Return cache if fresh
    if _cache_time and (now - _cache_time).seconds < 300 and _msg_cache:
        return _msg_cache

    ws   = _sheet_ws or get_sheet()
    rows = ws.get_all_values()
    if len(rows) < 2:
        return []

    headers = rows[0]
    cutoff  = now - timedelta(hours=hours)
    msgs    = []

    for row in reversed(rows[1:]):   # newest first
        if len(msgs) >= limit:
            break
        try:
            row_dict = dict(zip(headers, row))
            ts_str   = row_dict.get("Timestamp", "")
            if not ts_str:
                continue
            ts = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
            if ts < cutoff:
                break
            msgs.append({
                "date":      ts_str,
                "channel":   row_dict.get("Channel", ""),
                "text":      row_dict.get("Text", ""),
                "hasSignal": row_dict.get("Has Signal", "NO") == "YES",
                "asset":     row_dict.get("Asset", ""),
                "direction": row_dict.get("Direction", ""),
            })
        except Exception:
            continue

    _msg_cache  = msgs
    _cache_time = now
    log.info(f"Sheet read: {len(msgs)} messages in last {hours}h")
    return msgs

def write_message(msg, channel_name: str, channel_username: str):
    """Append one message row and invalidate cache."""
    global _cache_time
    ws      = _sheet_ws or get_sheet()
    now     = datetime.now(timezone.utc)
    text    = (msg.text or msg.caption or "").strip()
    has_sig = bool(SIGNAL_RE.search(text))
    asset   = (ASSET_RE.search(text) or type("", (), {"group": lambda s,x: ""})()).group(0) if has_sig else ""
    dirn    = (DIRECTION_RE.search(text) or type("", (), {"group": lambda s,x: ""})()).group(0) if has_sig else ""
    row     = [
        now.isoformat(), now.strftime("%Y-%m-%d"), now.strftime("%H:%M:%S"),
        channel_name, channel_username, str(msg.id), text[:500],
        "YES" if has_sig else "NO", asset.upper() if asset else "", dirn.upper() if dirn else "",
        str(len(text.split())),
    ]
    ws.append_row(row, value_input_option="USER_ENTERED")
    _cache_time = None   # invalidate cache

# ─── FastAPI app ───────────────────────────────────────────────────────────────
api = FastAPI(title="TeleTrade Intel API", version="2.0.0")

api.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@api.get("/")
def health():
    return {
        "status":   "running",
        "service":  "TeleTrade Intel",
        "version":  "2.0.0",
        "sheet":    bool(SHEET_ID),
        "channels": len(CHANNELS),
        "cached":   len(_msg_cache),
        "time":     datetime.now(timezone.utc).isoformat(),
    }

@api.get("/data")
def get_data(hours: int = Query(24, ge=1, le=168), limit: int = Query(100, ge=1, le=500)):
    """
    Return recent messages from Google Sheets.
    ?hours=24   — how many hours back to look (default 24, max 168)
    ?limit=100  — max messages to return (default 100, max 500)
    """
    try:
        msgs = read_messages(hours=hours, limit=limit)
        return {
            "ok":       True,
            "count":    len(msgs),
            "hours":    hours,
            "messages": msgs,
        }
    except Exception as e:
        log.error(f"GET /data error: {e}")
        return {"ok": False, "error": str(e), "messages": []}

@api.get("/data/signals")
def get_signals(hours: int = Query(24, ge=1, le=168)):
    """Return only messages flagged as trading signals."""
    try:
        msgs    = read_messages(hours=hours, limit=500)
        signals = [m for m in msgs if m["hasSignal"]]
        return {"ok": True, "count": len(signals), "signals": signals}
    except Exception as e:
        return {"ok": False, "error": str(e), "signals": []}

# ─── Run API in background thread ─────────────────────────────────────────────
def run_api():
    uvicorn.run(api, host="0.0.0.0", port=PORT, log_level="warning")

# ─── Telethon listener ────────────────────────────────────────────────────────
async def main():
    if not API_ID or not API_HASH:
        log.error("TELEGRAM_API_ID / TELEGRAM_API_HASH missing. Get from https://my.telegram.org/apps")
        return
    if not CHANNELS:
        log.error("TELEGRAM_CHANNELS is empty.")
        return
    if not SHEET_ID:
        log.error("GOOGLE_SHEET_ID is required.")
        return

    # Start API server in background thread
    t = Thread(target=run_api, daemon=True)
    t.start()
    log.info(f"✓ API server running on port {PORT}")

    log.info(f"Connecting to Telegram as {PHONE}…")
    client = TelegramClient(SESSION_NAME, API_ID, API_HASH)
    await client.start(phone=PHONE)

    me = await client.get_me()
    log.info(f"✓ Logged in as {me.first_name} (@{me.username})")

    # Resolve channels
    channel_map = {}
    for username in CHANNELS:
        try:
            entity = await client.get_entity(username)
            channel_map[entity.id] = (getattr(entity, "title", username), username)
            log.info(f"  ✓ Watching: {entity.title} (@{username})")
        except Exception as e:
            log.warning(f"  ✗ Could not resolve @{username}: {e}")

    if not channel_map:
        log.error("No channels resolved.")
        return

    # Connect to Sheets
    log.info("Connecting to Google Sheets…")
    get_sheet()
    log.info(f"✓ Sheet ready: {SHEET_ID}")
    log.info(f"\n🟢 Listening on {len(channel_map)} channel(s). API at http://localhost:{PORT}/data\n")

    @client.on(events.NewMessage(chats=list(channel_map.keys())))
    async def handler(event):
        msg  = event.message
        text = (msg.text or msg.caption or "").strip()
        if not text or len(text) < 8:
            return
        chat      = await event.get_chat()
        name, usr = channel_map.get(chat.id, (str(chat.id), "unknown"))
        try:
            write_message(msg, name, usr)
            log.info(f"[{name}] {text[:80]}…")
        except Exception as e:
            log.error(f"Sheet write error: {e}")

    await client.run_until_disconnected()

if __name__ == "__main__":
    asyncio.run(main())

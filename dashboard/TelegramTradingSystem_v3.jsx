import { useState, useCallback, useRef, useEffect } from "react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, AreaChart, Area } from "recharts";

// ─── Constants ────────────────────────────────────────────────────────────────
const SENTIMENT_SCORE = { BULLISH: 3, NEUTRAL: 2, CAUTIOUS: 1, BEARISH: 0 };
const SENTIMENT_COLOR = { BULLISH: "#00FF9F", NEUTRAL: "#FFC800", CAUTIOUS: "#FF9600", BEARISH: "#FF4B4B" };
const CATEGORY_COLOR  = { Stocks: "#38BDF8", Forex: "#00FF9F", Crypto: "#FB923C", Gold: "#FCD34D", Unknown: "#94A3B8" };

const SAMPLE_MESSAGES = [
  { channel: "Nasdaq/Gold Signals", date: new Date().toISOString(), text: "🚀 NASDAQ bullish divergence 4H. Resistance 19,850. Entry: 19,780 | Target: 20,100 | SL: 19,600. Volume confirms." },
  { channel: "Nasdaq/Gold Signals", date: new Date().toISOString(), text: "GOLD XAU/USD consolidating near 3,320. Fed minutes tomorrow — key catalyst. Bias NEUTRAL until 3,340 break." },
  { channel: "United Kings",        date: new Date().toISOString(), text: "EUR/USD SELL. Entry 1.0845 TP1 1.0810 TP2 1.0780 SL 1.0870. DXY strengthening — GBPUSD shorts also valid." },
  { channel: "United Kings",        date: new Date().toISOString(), text: "CPI Friday — next major macro catalyst. Reducing risk exposure ahead of print. Patience key this week." },
  { channel: "Kara Trading",        date: new Date().toISOString(), text: "BTC holding 105k support. ETH/BTC ratio improving — altcoin season signal. SOL above $175 for momentum play." },
  { channel: "TU Crypto News",      date: new Date().toISOString(), text: "⚠️ Large BTC whale transfer on-chain. Markets thin overnight — reduce position size until NY open confirms direction." },
  { channel: "Learn2Trade",         date: new Date().toISOString(), text: "NVDA earnings next week. Options IV elevated. Sell premium or wait post-earnings for directional clarity." },
  { channel: "Alt Signals",         date: new Date().toISOString(), text: "S&P 500 ATH but breadth narrowing — mega-caps only driving. Defensive positioning for new longs recommended." },
];

// ─── Micro components ──────────────────────────────────────────────────────────
const mono = { fontFamily: "'IBM Plex Mono', monospace" };

function Badge({ label, color, sm }) {
  return (
    <span style={{
      background: color + "1A", color, border: `1px solid ${color}35`,
      padding: sm ? "1px 7px" : "3px 10px",
      borderRadius: 20, fontSize: sm ? 10 : 11,
      fontWeight: 700, letterSpacing: "0.07em", ...mono, whiteSpace: "nowrap",
    }}>{label}</span>
  );
}

function Dot({ color, pulse }) {
  return <div style={{
    width: 7, height: 7, borderRadius: "50%", background: color, flexShrink: 0,
    animation: pulse ? "pulse 2s infinite" : "none",
  }} />;
}

function Spinner({ size = 28 }) {
  return <div style={{
    width: size, height: size, borderRadius: "50%",
    border: `3px solid rgba(56,189,248,0.15)`,
    borderTop: `3px solid #38BDF8`,
    animation: "spin 0.7s linear infinite", margin: "0 auto",
  }} />;
}

function Card({ children, style }) {
  return <div style={{
    background: "rgba(255,255,255,0.025)", border: "1px solid rgba(255,255,255,0.07)",
    borderRadius: 14, ...style,
  }}>{children}</div>;
}

function SectionLabel({ children }) {
  return <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", letterSpacing: "0.14em", ...mono, marginBottom: 14 }}>{children}</div>;
}

// ─── Claude analysis ──────────────────────────────────────────────────────────
async function analyzeMessages(msgList) {
  const text = msgList.slice(0, 40).map(m => `[${m.channel}] ${(m.text||"").slice(0,200)}`).join("\n");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 2000,
      messages: [{
        role: "user",
        content: `You are a trading analyst. Analyze these messages. Return ONLY valid compact JSON (no markdown, no backticks). Keep ALL string values under 15 words. Max 5 signals.

{"overallSentiment":"BULLISH|BEARISH|NEUTRAL|CAUTIOUS","summary":"2 short sentences","recommendation":"1 short sentence","markets":{"STOCKS":{"sentiment":"BULLISH|BEARISH|NEUTRAL|CAUTIOUS","note":"brief"},"FOREX":{"sentiment":"BULLISH|BEARISH|NEUTRAL|CAUTIOUS","note":"brief"},"CRYPTO":{"sentiment":"BULLISH|BEARISH|NEUTRAL|CAUTIOUS","note":"brief"},"GOLD":{"sentiment":"BULLISH|BEARISH|NEUTRAL|CAUTIOUS","note":"brief"}},"signals":[{"asset":"","direction":"BUY|SELL|HOLD|WATCH","sentiment":"BULLISH|BEARISH|NEUTRAL|CAUTIOUS","channel":"","category":"Stocks|Forex|Crypto|Gold","summary":"brief","entry":null,"target":null,"stop":null}],"themes":["t1","t2","t3","t4"],"risks":["r1","r2","r3"],"emailSubject":"subject"}

Messages:
${text}`
      }]
    })
  });
  const data = await res.json();
  const raw = data.content?.find(b => b.type === "text")?.text || "{}";
  return JSON.parse(raw.replace(/```json|```/g, "").trim());
}

// ─── Parse Google Sheets CSV export ──────────────────────────────────────────
function parseSheetsCSV(csvText) {
  const rows = csvText.trim().split("\n").map(r => r.split(",").map(c => c.replace(/^"|"$/g, "").trim()));
  const [headers, ...data] = rows;
  const idx = (h) => headers.findIndex(x => x === h);
  return data
    .filter(r => r[idx("Text")]?.length > 10)
    .map(r => ({
      date:    r[idx("Timestamp")] || new Date().toISOString(),
      channel: r[idx("Channel")]   || "Unknown",
      text:    r[idx("Text")]      || "",
    }))
    .filter(m => m.text);
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function App() {
  const [page, setPage]             = useState("dashboard");
  const [subTab, setSubTab]         = useState("signals");
  const [source, setSource]         = useState("auto"); // "auto" | "upload"
  const [messages, setMessages]     = useState([]);
  const [analysis, setAnalysis]     = useState(null);
  const [history, setHistory]       = useState([]);
  const [selectedDay, setSelectedDay] = useState(null);
  const [loading, setLoading]       = useState(false);
  const [autoStatus, setAutoStatus] = useState("idle"); // "idle"|"fetching"|"ok"|"error"
  const [error, setError]           = useState(null);
  const [dragOver, setDragOver]     = useState(false);
  const [sheetId, setSheetId]       = useState("");
  const [savedSheetId, setSavedSheetId] = useState("");
  const [modal, setModal]           = useState(null); // "email"|"sheets"|"setup"
  const fileRef = useRef();

  // Load persisted data
  useEffect(() => {
    (async () => {
      try {
        const h = await window.storage.get("tt_history");
        if (h?.value) setHistory(JSON.parse(h.value));
        const s = await window.storage.get("tt_sheet_id");
        if (s?.value) { setSavedSheetId(s.value); setSheetId(s.value); }
      } catch {}
    })();
  }, []);

  const saveHistory = useCallback(async (result, msgs) => {
    const entry = { ...result, date: new Date().toISOString(), msgCount: msgs.length };
    const updated = [entry, ...history].slice(0, 60);
    setHistory(updated);
    try { await window.storage.set("tt_history", JSON.stringify(updated)); } catch {}
  }, [history]);

  const saveSheetId = async (id) => {
    setSavedSheetId(id);
    try { await window.storage.set("tt_sheet_id", id); } catch {}
  };

  // ── Fetch from bot API server (no CORS issues) ────────────────────────────
  const fetchFromSheets = useCallback(async (id) => {
    const serverUrl = id || savedSheetId;
    if (!serverUrl) { setError("No server URL saved. Enter your Railway URL in the Setup tab."); return; }
    setAutoStatus("fetching"); setError(null);
    try {
      const url = `${serverUrl.replace(/\/$/, "")}/data?hours=24&limit=100`;
      const res  = await fetch(url);
      if (!res.ok) throw new Error(`Server returned ${res.status} — is your Railway bot running?`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Server error");
      if (!json.messages?.length) throw new Error("No messages yet — bot is running but channels haven't posted. Try sample analysis.");
      setAutoStatus("ok");
      setSource("auto");
      await runAnalysis(json.messages);
    } catch (e) {
      setAutoStatus("error");
      setError(e.message);
    }
  }, [savedSheetId]);

  // ── Parse uploaded file(s) ────────────────────────────────────────────────
  const parseFile = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target.result;
        // Try JSON (Telegram export)
        if (file.name.endsWith(".json")) {
          const json = JSON.parse(text);
          let msgs = [];
          if (json.messages) {
            msgs = json.messages
              .filter(m => m.type === "message" && m.text)
              .map(m => ({
                text: Array.isArray(m.text) ? m.text.map(t => typeof t==="string"?t:t.text||"").join("") : String(m.text),
                date: m.date, channel: json.name || file.name.replace(".json",""),
              }));
          } else if (Array.isArray(json)) { msgs = json; }
          if (!msgs.length) reject(new Error("No messages in " + file.name));
          else resolve(msgs);
        }
        // CSV (Google Sheets export)
        else if (file.name.endsWith(".csv")) {
          resolve(parseSheetsCSV(text));
        } else { reject(new Error("Unsupported file: " + file.name)); }
      } catch(err) { reject(err); }
    };
    reader.readAsText(file);
  });

  const handleFiles = useCallback(async (fileList) => {
    setError(null);
    const valid = Array.from(fileList).filter(f => f.name.endsWith(".json") || f.name.endsWith(".csv"));
    if (!valid.length) { setError("Upload .json (Telegram) or .csv (Sheets export) files"); return; }
    try {
      const all = (await Promise.all(valid.map(parseFile))).flat();
      setSource("upload");
      await runAnalysis(all);
    } catch(e) { setError(e.message); setLoading(false); }
  }, []);

  const runAnalysis = useCallback(async (msgs) => {
    setLoading(true); setError(null);
    try {
      const result = await analyzeMessages(msgs);
      setAnalysis(result); setMessages(msgs);
      await saveHistory(result, msgs);
      setSubTab("signals"); setPage("dashboard");
    } catch(e) { setError("Analysis failed: " + e.message); }
    finally { setLoading(false); }
  }, [saveHistory]);

  // ── Helpers ───────────────────────────────────────────────────────────────
  const sentColor = (s) => SENTIMENT_COLOR[s] || "#aaa";
  const fmt = (d) => new Date(d).toLocaleDateString("en-US", { month:"short", day:"numeric" });

  const activeAnalysis = selectedDay || analysis;
  const activeDate = selectedDay?.date || new Date().toISOString();

  const emailBody = activeAnalysis ? `Daily Trading Brief — ${fmt(activeDate)}
Overall: ${activeAnalysis.overallSentiment}

RECOMMENDATION
${activeAnalysis.recommendation}

MARKET OVERVIEW
• Stocks: ${activeAnalysis.markets?.STOCKS?.sentiment} — ${activeAnalysis.markets?.STOCKS?.note}
• Forex:  ${activeAnalysis.markets?.FOREX?.sentiment} — ${activeAnalysis.markets?.FOREX?.note}
• Crypto: ${activeAnalysis.markets?.CRYPTO?.sentiment} — ${activeAnalysis.markets?.CRYPTO?.note}
• Gold:   ${activeAnalysis.markets?.GOLD?.sentiment} — ${activeAnalysis.markets?.GOLD?.note}

TOP SIGNALS
${activeAnalysis.signals?.slice(0,6).map(s=>`• ${s.asset} ${s.direction} — ${s.summary}${s.entry?` | E:${s.entry}`:""}${s.target?` TP:${s.target}`:""}${s.stop?` SL:${s.stop}`:""}`).join("\n")}

KEY THEMES
${activeAnalysis.themes?.map(t=>`• ${t}`).join("\n")}

RISKS
${activeAnalysis.risks?.map(r=>`• ${r}`).join("\n")}

— TeleTrade Intel · Not financial advice` : "";

  const csvData = (() => {
    const rows = [["Date","Overall","Stocks","Forex","Crypto","Gold","Signals","Top Asset","Recommendation"]];
    history.forEach(h => rows.push([
      fmt(h.date), h.overallSentiment,
      h.markets?.STOCKS?.sentiment||"", h.markets?.FOREX?.sentiment||"",
      h.markets?.CRYPTO?.sentiment||"", h.markets?.GOLD?.sentiment||"",
      h.signals?.length||0, h.signals?.[0]?.asset||"",
      (h.recommendation||"").replace(/,/g,""),
    ]));
    return rows.map(r=>r.join(",")).join("\n");
  })();

  // Trend chart data
  const chartData = [...history].reverse().slice(-14).map(h => ({
    date: fmt(h.date),
    overall: SENTIMENT_SCORE[h.overallSentiment] ?? 2,
    stocks:  SENTIMENT_SCORE[h.markets?.STOCKS?.sentiment] ?? 2,
    crypto:  SENTIMENT_SCORE[h.markets?.CRYPTO?.sentiment] ?? 2,
    forex:   SENTIMENT_SCORE[h.markets?.FOREX?.sentiment]  ?? 2,
  }));

  const NAV = [
    { id:"dashboard", icon:"⚡", label:"Brief" },
    { id:"live",      icon:"🔴", label:"Live Feed" },
    { id:"trends",    icon:"📈", label:"Trends" },
    { id:"history",   icon:"📅", label:"History" },
    { id:"setup",     icon:"⚙",  label:"Setup" },
  ];

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div style={{ minHeight:"100vh", background:"#070D18", color:"#E2E8F0", fontFamily:"'DM Sans',sans-serif" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@300;400;500;600;700&family=IBM+Plex+Mono:wght@400;600&display=swap');
        @keyframes fadeUp { from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)} }
        @keyframes spin   { to{transform:rotate(360deg)} }
        @keyframes pulse  { 0%,100%{opacity:1}50%{opacity:.3} }
        @keyframes glow   { 0%,100%{box-shadow:0 0 12px rgba(0,255,159,0.3)}50%{box-shadow:0 0 24px rgba(0,255,159,0.6)} }
        *{box-sizing:border-box}
        ::-webkit-scrollbar{width:3px;height:3px}
        ::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.08);border-radius:2px}
        button:hover{opacity:.85;transition:opacity .15s}
      `}</style>

      {/* ── Top bar ── */}
      <div style={{
        position:"sticky", top:0, zIndex:60,
        background:"rgba(7,13,24,0.92)", backdropFilter:"blur(16px)",
        borderBottom:"1px solid rgba(255,255,255,0.06)",
        padding:"12px 22px", display:"flex", justifyContent:"space-between", alignItems:"center",
      }}>
        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
          <Dot color="#00FF9F" pulse />
          <span style={{ ...mono, fontSize:13, fontWeight:600, letterSpacing:"0.04em" }}>
            TELE<span style={{color:"#38BDF8"}}>TRADE</span> <span style={{color:"rgba(255,255,255,0.35)"}}>INTEL</span>
          </span>
          {savedSheetId && <Badge label="LIVE" color="#00FF9F" sm />}
        </div>

        <div style={{ display:"flex", gap:2 }}>
          {NAV.map(n => (
            <button key={n.id} onClick={()=>setPage(n.id)} style={{
              padding:"6px 14px", borderRadius:8, border:"none", cursor:"pointer",
              fontSize:12, fontWeight:600,
              background: page===n.id ? "rgba(56,189,248,0.15)" : "transparent",
              color: page===n.id ? "#38BDF8" : "rgba(255,255,255,0.4)",
            }}>{n.icon} {n.label}</button>
          ))}
        </div>

        <div style={{ display:"flex", gap:8 }}>
          {savedSheetId && (
            <button onClick={()=>fetchFromSheets()} style={{
              padding:"6px 16px", borderRadius:8, border:"1px solid rgba(0,255,159,0.25)",
              background:"rgba(0,255,159,0.08)", color:"#00FF9F", cursor:"pointer", fontSize:12, fontWeight:600,
              animation: autoStatus==="ok" ? "glow 2s infinite" : "none",
            }}>
              {autoStatus==="fetching" ? "⟳ Fetching…" : "🔄 Refresh"}
            </button>
          )}
          {activeAnalysis && <>
            <button onClick={()=>setModal("email")} style={{ padding:"6px 14px", borderRadius:8, border:"1px solid rgba(255,255,255,0.1)", background:"transparent", color:"rgba(255,255,255,0.55)", cursor:"pointer", fontSize:12 }}>📧</button>
            <button onClick={()=>setModal("sheets")} style={{ padding:"6px 14px", borderRadius:8, border:"1px solid rgba(255,255,255,0.1)", background:"transparent", color:"rgba(255,255,255,0.55)", cursor:"pointer", fontSize:12 }}>📊</button>
          </>}
        </div>
      </div>

      <div style={{ maxWidth:940, margin:"0 auto", padding:"28px 20px" }}>

        {/* ── DASHBOARD PAGE ── */}
        {page==="dashboard" && (
          <div>
            {/* Input area when no analysis */}
            {!analysis && !loading && (
              <div style={{ animation:"fadeUp .4s ease both" }}>
                {savedSheetId ? (
                  // Auto mode — big refresh button
                  <div style={{
                    background:"linear-gradient(135deg,rgba(0,255,159,0.06),rgba(56,189,248,0.04))",
                    border:"1px solid rgba(0,255,159,0.15)", borderRadius:18,
                    padding:"48px 32px", textAlign:"center", marginBottom:20,
                  }}>
                    <div style={{ fontSize:40, marginBottom:12 }}>🔗</div>
                    <div style={{ fontSize:17, fontWeight:600, marginBottom:6 }}>Connected to Google Sheets</div>
                    <div style={{ fontSize:13, color:"rgba(255,255,255,0.4)", marginBottom:24 }}>Pulling live data from your Telegram bot pipeline</div>
                    <button onClick={()=>fetchFromSheets()} style={{
                      background:"rgba(0,255,159,0.12)", color:"#00FF9F", border:"1px solid rgba(0,255,159,0.3)",
                      padding:"12px 32px", borderRadius:10, cursor:"pointer", fontSize:15, fontWeight:700,
                    }}>⚡ Pull Latest & Analyze</button>
                    <div style={{ marginTop:16, fontSize:12, color:"rgba(255,255,255,0.25)" }}>Or drop a file below for manual mode</div>
                  </div>
                ) : (
                  <div style={{
                    border:"2px dashed rgba(255,255,255,0.08)", borderRadius:16, padding:"36px 24px",
                    textAlign:"center", marginBottom:20,
                  }}>
                    <div style={{ fontSize:13, color:"rgba(255,255,255,0.4)", marginBottom:16 }}>No live connection yet — <button onClick={()=>setPage("setup")} style={{background:"none",border:"none",color:"#38BDF8",cursor:"pointer",fontSize:13,fontWeight:600}}>set up auto-pipeline →</button></div>
                  </div>
                )}

                {/* Drop zone */}
                <div
                  onDragOver={e=>{e.preventDefault();setDragOver(true);}}
                  onDragLeave={()=>setDragOver(false)}
                  onDrop={e=>{e.preventDefault();setDragOver(false);handleFiles(e.dataTransfer.files);}}
                  onClick={()=>fileRef.current?.click()}
                  style={{
                    border:`2px dashed ${dragOver?"#38BDF8":"rgba(255,255,255,0.07)"}`,
                    borderRadius:14, padding:"22px 20px", textAlign:"center", cursor:"pointer",
                    background: dragOver?"rgba(56,189,248,0.04)":"rgba(255,255,255,0.01)",
                    marginBottom:16,
                  }}>
                  <input ref={fileRef} type="file" accept=".json,.csv" multiple style={{display:"none"}} onChange={e=>handleFiles(e.target.files)} />
                  <div style={{ fontSize:24, marginBottom:6 }}>📂</div>
                  <div style={{ fontSize:13, color:"rgba(255,255,255,0.5)" }}>Drop Telegram <span style={{color:"#38BDF8"}}>.json</span> or Sheets <span style={{color:"#38BDF8"}}>.csv</span> — multiple files ok</div>
                </div>

                <button onClick={()=>runAnalysis(SAMPLE_MESSAGES)} style={{
                  background:"rgba(255,255,255,0.04)", color:"rgba(255,255,255,0.5)",
                  border:"1px solid rgba(255,255,255,0.08)", padding:"9px 20px",
                  borderRadius:8, cursor:"pointer", fontSize:13,
                }}>▶ Run sample analysis</button>
              </div>
            )}

            {error && <div style={{ background:"rgba(255,75,75,0.07)", border:"1px solid rgba(255,75,75,0.2)", borderRadius:10, padding:"11px 16px", marginBottom:16, color:"#FF6B6B", fontSize:13 }}>⚠ {error}</div>}

            {loading && <div style={{ textAlign:"center", padding:"64px 0" }}><Spinner /><div style={{ color:"rgba(255,255,255,0.35)", fontSize:13, marginTop:14 }}>Claude is reading the signals…</div></div>}

            {activeAnalysis && !loading && (
              <div style={{ animation:"fadeUp .4s ease both" }}>
                {/* Hero */}
                <div style={{
                  background:"linear-gradient(135deg,rgba(56,189,248,0.07),rgba(0,255,159,0.03))",
                  border:"1px solid rgba(56,189,248,0.12)", borderRadius:18, padding:"22px 26px", marginBottom:20,
                }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", flexWrap:"wrap", gap:8, marginBottom:12 }}>
                    <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                      <SectionLabel>DAILY RECOMMENDATION</SectionLabel>
                      {source==="auto" && <Badge label="LIVE" color="#00FF9F" sm />}
                    </div>
                    <Badge label={activeAnalysis.overallSentiment} color={sentColor(activeAnalysis.overallSentiment)} />
                  </div>
                  <p style={{ margin:"0 0 10px", fontSize:16, fontWeight:600, lineHeight:1.65 }}>{activeAnalysis.recommendation}</p>
                  <p style={{ margin:0, fontSize:13, color:"rgba(255,255,255,0.5)", lineHeight:1.7 }}>{activeAnalysis.summary}</p>
                </div>

                {/* Market grid */}
                {activeAnalysis.markets && (
                  <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:10, marginBottom:20 }}>
                    {Object.entries(activeAnalysis.markets).map(([mkt,d]) => (
                      <Card key={mkt} style={{ padding:"14px 16px", borderLeft:`3px solid ${sentColor(d.sentiment)}40` }}>
                        <SectionLabel>{mkt}</SectionLabel>
                        <Badge label={d.sentiment} color={sentColor(d.sentiment)} />
                        <div style={{ fontSize:11, color:"rgba(255,255,255,0.4)", marginTop:6, lineHeight:1.5 }}>{d.note}</div>
                      </Card>
                    ))}
                  </div>
                )}

                {/* Sub-tabs */}
                <div style={{ display:"flex", gap:3, marginBottom:16, background:"rgba(255,255,255,0.04)", padding:3, borderRadius:10, width:"fit-content" }}>
                  {[["signals",`SIGNALS (${activeAnalysis.signals?.length||0})`],["themes","THEMES & RISKS"],["raw",`RAW (${messages.length})`]].map(([id,lbl])=>(
                    <button key={id} onClick={()=>setSubTab(id)} style={{
                      padding:"5px 15px", borderRadius:7, border:"none", cursor:"pointer",
                      fontSize:10, fontWeight:700, letterSpacing:"0.06em", ...mono,
                      background:subTab===id?"rgba(56,189,248,0.15)":"transparent",
                      color:subTab===id?"#38BDF8":"rgba(255,255,255,0.35)",
                    }}>{lbl}</button>
                  ))}
                </div>

                {/* Signals */}
                {subTab==="signals" && activeAnalysis.signals?.map((s,i) => {
                  const cc = CATEGORY_COLOR[s.category]||"#94A3B8";
                  const dc = s.direction==="BUY"?"#00FF9F":s.direction==="SELL"?"#FF4B4B":"#FFC800";
                  return (
                    <div key={i} style={{
                      background:"rgba(255,255,255,0.02)", border:"1px solid rgba(255,255,255,0.06)",
                      borderRadius:12, padding:"14px 16px", marginBottom:10,
                      borderLeft:`3px solid ${cc}`, animation:`fadeUp .3s ease ${i*.06}s both`,
                    }}>
                      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8, flexWrap:"wrap", gap:6 }}>
                        <div style={{ display:"flex", alignItems:"center", gap:7 }}>
                          <span style={{ ...mono, fontWeight:700, fontSize:13, color:cc }}>{s.asset}</span>
                          <Badge label={s.direction} color={dc} sm />
                          <Badge label={s.sentiment} color={sentColor(s.sentiment)} sm />
                        </div>
                        <span style={{ fontSize:10, color:"rgba(255,255,255,0.25)", ...mono }}>{s.channel}</span>
                      </div>
                      <p style={{ margin:"0 0 8px", fontSize:13, color:"rgba(255,255,255,0.78)", lineHeight:1.6 }}>{s.summary}</p>
                      {(s.entry||s.target||s.stop) && (
                        <div style={{ display:"flex", gap:14, flexWrap:"wrap" }}>
                          {s.entry  && <span style={{ fontSize:11,...mono,color:"#38BDF8" }}>ENTRY {s.entry}</span>}
                          {s.target && <span style={{ fontSize:11,...mono,color:"#00FF9F" }}>TP {s.target}</span>}
                          {s.stop   && <span style={{ fontSize:11,...mono,color:"#FF4B4B" }}>SL {s.stop}</span>}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Themes */}
                {subTab==="themes" && (
                  <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14 }}>
                    <Card style={{ padding:20 }}>
                      <SectionLabel>KEY THEMES</SectionLabel>
                      {activeAnalysis.themes?.map((t,i)=>(
                        <div key={i} style={{ display:"flex", gap:8, marginBottom:10 }}>
                          <span style={{ color:"#00FF9F", flexShrink:0 }}>◆</span>
                          <span style={{ fontSize:13, color:"rgba(255,255,255,0.78)", lineHeight:1.5 }}>{t}</span>
                        </div>
                      ))}
                    </Card>
                    <Card style={{ padding:20 }}>
                      <SectionLabel>RISK FACTORS</SectionLabel>
                      {activeAnalysis.risks?.map((r,i)=>(
                        <div key={i} style={{ display:"flex", gap:8, marginBottom:10 }}>
                          <span style={{ color:"#FF4B4B", flexShrink:0 }}>⚠</span>
                          <span style={{ fontSize:13, color:"rgba(255,255,255,0.78)", lineHeight:1.5 }}>{r}</span>
                        </div>
                      ))}
                    </Card>
                  </div>
                )}

                {/* Raw */}
                {subTab==="raw" && messages.slice(0,30).map((m,i)=>(
                  <div key={i} style={{ background:"rgba(255,255,255,0.015)", border:"1px solid rgba(255,255,255,0.05)", borderRadius:10, padding:"11px 14px", marginBottom:7 }}>
                    <div style={{ fontSize:10, color:"rgba(255,255,255,0.25)", ...mono, marginBottom:4 }}>{m.channel} · {new Date(m.date).toLocaleTimeString()}</div>
                    <div style={{ fontSize:13, color:"rgba(255,255,255,0.7)", lineHeight:1.6 }}>{m.text}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── LIVE FEED PAGE ── */}
        {page==="live" && (
          <div>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:20 }}>
              <SectionLabel>LIVE SIGNAL FEED</SectionLabel>
              {savedSheetId && <button onClick={()=>fetchFromSheets()} style={{ padding:"7px 18px", borderRadius:8, border:"1px solid rgba(0,255,159,0.25)", background:"rgba(0,255,159,0.08)", color:"#00FF9F", cursor:"pointer", fontSize:12, fontWeight:600 }}>⟳ Refresh</button>}
            </div>
            {messages.length === 0 ? (
              <div style={{ textAlign:"center", padding:"60px 0", color:"rgba(255,255,255,0.3)" }}>No messages loaded yet — run an analysis first.</div>
            ) : (
              messages.slice(0,50).map((m,i) => (
                <div key={i} style={{
                  background:"rgba(255,255,255,0.02)", border:"1px solid rgba(255,255,255,0.055)",
                  borderRadius:10, padding:"12px 15px", marginBottom:8, display:"flex", gap:14, alignItems:"flex-start",
                }}>
                  <div style={{ width:40, flexShrink:0, textAlign:"center" }}>
                    <div style={{ width:8, height:8, borderRadius:"50%", background:CATEGORY_COLOR[m.category]||"#38BDF8", margin:"4px auto 0" }} />
                  </div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:10, color:"rgba(255,255,255,0.25)", ...mono, marginBottom:4 }}>
                      {m.channel} · {new Date(m.date).toLocaleString()}
                    </div>
                    <div style={{ fontSize:13, color:"rgba(255,255,255,0.72)", lineHeight:1.6 }}>{m.text}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* ── TRENDS PAGE ── */}
        {page==="trends" && (
          <div>
            <SectionLabel>SENTIMENT TRENDS — LAST 14 DAYS</SectionLabel>
            {chartData.length < 2 ? (
              <div style={{ textAlign:"center", padding:"60px 0", color:"rgba(255,255,255,0.3)" }}>Need at least 2 days of data. Keep running daily analyses!</div>
            ) : (
              <>
                <Card style={{ padding:22, marginBottom:20 }}>
                  <ResponsiveContainer width="100%" height={180}>
                    <AreaChart data={chartData} margin={{top:4,right:4,left:-28,bottom:0}}>
                      <defs>
                        <linearGradient id="gOverall" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%"  stopColor="#38BDF8" stopOpacity={0.15}/>
                          <stop offset="95%" stopColor="#38BDF8" stopOpacity={0}/>
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="2 4" stroke="rgba(255,255,255,0.04)" />
                      <XAxis dataKey="date" tick={{fill:"rgba(255,255,255,0.25)",fontSize:10}} axisLine={false} tickLine={false} />
                      <YAxis domain={[0,3]} ticks={[0,1,2,3]} tick={{fill:"rgba(255,255,255,0.15)",fontSize:9}} axisLine={false} tickLine={false} />
                      <Tooltip contentStyle={{background:"#0F172A",border:"1px solid rgba(255,255,255,0.1)",borderRadius:8,fontSize:11}} />
                      <Area type="monotone" dataKey="overall" stroke="#38BDF8" strokeWidth={2} fill="url(#gOverall)" name="Overall" />
                      <Line type="monotone" dataKey="stocks" stroke="#38BDF8" strokeWidth={1.5} dot={false} strokeDasharray="4 3" name="Stocks" />
                      <Line type="monotone" dataKey="crypto" stroke="#FB923C" strokeWidth={1.5} dot={false} strokeDasharray="4 3" name="Crypto" />
                      <Line type="monotone" dataKey="forex"  stroke="#00FF9F" strokeWidth={1.5} dot={false} strokeDasharray="4 3" name="Forex" />
                    </AreaChart>
                  </ResponsiveContainer>
                  <div style={{ display:"flex", gap:16, marginTop:10, flexWrap:"wrap" }}>
                    {[["Overall","#38BDF8"],["Stocks","#38BDF8"],["Crypto","#FB923C"],["Forex","#00FF9F"]].map(([l,c])=>(
                      <div key={l} style={{ display:"flex", alignItems:"center", gap:5 }}>
                        <div style={{ width:18, height:2, background:c, borderRadius:1 }} />
                        <span style={{ fontSize:10, color:"rgba(255,255,255,0.35)" }}>{l}</span>
                      </div>
                    ))}
                  </div>
                </Card>

                <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:12 }}>
                  {["STOCKS","FOREX","CRYPTO","GOLD"].map(mkt => {
                    const counts = {BULLISH:0,NEUTRAL:0,CAUTIOUS:0,BEARISH:0};
                    history.forEach(h=>{ const s=h.markets?.[mkt]?.sentiment; if(s) counts[s]++; });
                    const [topSent] = Object.entries(counts).sort((a,b)=>b[1]-a[1]);
                    return (
                      <Card key={mkt} style={{ padding:16 }}>
                        <SectionLabel>{mkt}</SectionLabel>
                        <Badge label={topSent[0]} color={sentColor(topSent[0])} />
                        <div style={{ fontSize:11, color:"rgba(255,255,255,0.3)", marginTop:6 }}>{topSent[1]}/{history.length} days dominant</div>
                        <div style={{ marginTop:10 }}>
                          {Object.entries(counts).filter(([,v])=>v>0).map(([k,v])=>(
                            <div key={k} style={{ display:"flex", justifyContent:"space-between", marginBottom:3 }}>
                              <span style={{ fontSize:10, color:sentColor(k) }}>{k}</span>
                              <span style={{ fontSize:10, color:"rgba(255,255,255,0.25)", ...mono }}>{v}d</span>
                            </div>
                          ))}
                        </div>
                      </Card>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {/* ── HISTORY PAGE ── */}
        {page==="history" && (
          <div>
            <SectionLabel>BRIEF HISTORY ({history.length} days)</SectionLabel>
            {history.length === 0 ? (
              <div style={{ textAlign:"center", padding:"60px 0", color:"rgba(255,255,255,0.3)" }}>No history yet.</div>
            ) : (
              <div style={{ display:"grid", gap:8 }}>
                {history.map((h,i)=>(
                  <div key={i} onClick={()=>{setSelectedDay(h);setPage("dashboard");setSubTab("signals");}}
                    style={{
                      background:"rgba(255,255,255,0.02)", border:"1px solid rgba(255,255,255,0.06)",
                      borderRadius:11, padding:"13px 16px", cursor:"pointer", display:"flex",
                      justifyContent:"space-between", alignItems:"center", gap:10, flexWrap:"wrap",
                    }}>
                    <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                      <span style={{ ...mono, fontSize:12, color:"rgba(255,255,255,0.5)" }}>{fmt(h.date)}</span>
                      <Badge label={h.overallSentiment} color={sentColor(h.overallSentiment)} sm />
                    </div>
                    <div style={{ fontSize:11, color:"rgba(255,255,255,0.3)", flex:1, textAlign:"center" }}>
                      {h.signals?.length||0} signals · {h.msgCount||0} msgs
                    </div>
                    <div style={{ fontSize:11, color:"rgba(255,255,255,0.35)", maxWidth:300, textAlign:"right", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                      {h.recommendation}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── SETUP PAGE ── */}
        {page==="setup" && (
          <div>
            <SectionLabel>PHASE 2 — FULL AUTOMATION SETUP</SectionLabel>

            {/* Step cards */}
            {[
              {
                n:"01", color:"#38BDF8", title:"Create a Telegram Bot",
                content: <div style={{ fontSize:13, color:"rgba(255,255,255,0.6)", lineHeight:1.9 }}>
                  1. Open Telegram → search <strong style={{color:"#fff"}}>@BotFather</strong><br/>
                  2. Send <code style={{background:"rgba(255,255,255,0.08)",padding:"1px 6px",borderRadius:4}}>/newbot</code> → give it a name e.g. <em>MyTradeBriefBot</em><br/>
                  3. Copy your <strong style={{color:"#38BDF8"}}>Bot Token</strong> (looks like <code style={{background:"rgba(255,255,255,0.08)",padding:"1px 6px",borderRadius:4}}>123456:ABC-xyz…</code>)<br/>
                  4. Add the bot as an <strong style={{color:"#fff"}}>admin</strong> to each trading channel
                </div>
              },
              {
                n:"02", color:"#00FF9F", title:"Create a Google Service Account",
                content: <div style={{ fontSize:13, color:"rgba(255,255,255,0.6)", lineHeight:1.9 }}>
                  1. Go to <strong style={{color:"#fff"}}>console.cloud.google.com</strong> → New Project<br/>
                  2. Enable <strong style={{color:"#fff"}}>Google Sheets API</strong><br/>
                  3. Create a <strong style={{color:"#fff"}}>Service Account</strong> → download JSON key<br/>
                  4. Create a <strong style={{color:"#fff"}}>Google Sheet</strong> → share it with the service account email (Editor)<br/>
                  5. Copy the <strong style={{color:"#38BDF8"}}>Sheet ID</strong> from the URL
                </div>
              },
              {
                n:"03", color:"#FB923C", title:"Deploy the Bot Server (Railway — free)",
                content: <div style={{ fontSize:13, color:"rgba(255,255,255,0.6)", lineHeight:1.9 }}>
                  1. Download the bot code below (server.js + package.json)<br/>
                  2. Push to a <strong style={{color:"#fff"}}>GitHub repo</strong><br/>
                  3. Go to <strong style={{color:"#fff"}}>railway.app</strong> → New Project → Deploy from GitHub<br/>
                  4. Add environment variables from <code style={{background:"rgba(255,255,255,0.08)",padding:"1px 6px",borderRadius:4}}>.env.example</code><br/>
                  5. Upload your <code style={{background:"rgba(255,255,255,0.08)",padding:"1px 6px",borderRadius:4}}>google-credentials.json</code> as a file variable<br/>
                  6. Once deployed, hit <code style={{background:"rgba(255,255,255,0.08)",padding:"1px 6px",borderRadius:4}}>POST /setup-webhook</code> to register with Telegram
                </div>
              },
              {
                n:"04", color:"#FCD34D", title:"Connect This Dashboard",
                content: <div>
                  <div style={{ fontSize:13, color:"rgba(255,255,255,0.6)", lineHeight:1.9, marginBottom:14 }}>
                    Once your bot is deployed on Railway, paste the public URL here.<br/>
                    e.g. <strong style={{color:"#38BDF8"}}>https://teletrade-intel.up.railway.app</strong><br/>
                    The dashboard will call <code style={{background:"rgba(255,255,255,0.08)",padding:"1px 6px",borderRadius:4}}>/data</code> on your server — no CORS issues.
                  </div>
                  <div style={{ display:"flex", gap:8 }}>
                    <input
                      value={sheetId}
                      onChange={e=>setSheetId(e.target.value)}
                      placeholder="https://your-app.up.railway.app"
                      style={{
                        flex:1, background:"rgba(255,255,255,0.06)", border:"1px solid rgba(255,255,255,0.12)",
                        borderRadius:8, padding:"9px 14px", color:"#fff", fontSize:13, outline:"none",
                        fontFamily:"IBM Plex Mono,monospace",
                      }}
                    />
                    <button onClick={async ()=>{ await saveSheetId(sheetId); fetchFromSheets(sheetId); }} style={{
                      background:"rgba(252,211,77,0.12)", color:"#FCD34D", border:"1px solid rgba(252,211,77,0.25)",
                      padding:"9px 20px", borderRadius:8, cursor:"pointer", fontSize:13, fontWeight:600,
                    }}>Connect</button>
                  </div>
                  {savedSheetId && <div style={{ fontSize:11, color:"#00FF9F", marginTop:8 }}>✓ Connected: {savedSheetId}</div>}
                </div>
              },
            ].map(s => (
              <div key={s.n} style={{ display:"flex", gap:20, marginBottom:28 }}>
                <div style={{ fontSize:30, ...mono, fontWeight:700, color:s.color+"35", flexShrink:0, width:50, lineHeight:1, paddingTop:4 }}>{s.n}</div>
                <Card style={{ flex:1, padding:20 }}>
                  <div style={{ fontSize:14, fontWeight:700, color:s.color, marginBottom:12 }}>{s.title}</div>
                  {s.content}
                </Card>
              </div>
            ))}

            <Card style={{ padding:20, background:"rgba(56,189,248,0.04)", borderColor:"rgba(56,189,248,0.12)" }}>
              <div style={{ fontSize:11, color:"#38BDF8", letterSpacing:"0.1em", ...mono, marginBottom:8 }}>💡 ARCHITECTURE OVERVIEW</div>
              <div style={{ fontSize:13, color:"rgba(255,255,255,0.55)", lineHeight:1.8 }}>
                <strong style={{color:"#fff"}}>Telegram channels</strong> → Bot receives every message → <strong style={{color:"#fff"}}>Bot server</strong> (Railway, free) → Writes to <strong style={{color:"#fff"}}>Google Sheet</strong> → This dashboard fetches the sheet → <strong style={{color:"#fff"}}>Claude analyzes</strong> all messages → Daily brief generated instantly. Zero manual steps once set up.
              </div>
            </Card>
          </div>
        )}
      </div>

      {/* ── EMAIL MODAL ── */}
      {modal==="email" && (
        <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.75)",backdropFilter:"blur(6px)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:100,padding:20 }}>
          <Card style={{ maxWidth:580, width:"100%", maxHeight:"80vh", overflow:"auto", padding:28 }}>
            <div style={{ display:"flex", justifyContent:"space-between", marginBottom:16 }}>
              <div style={{ fontSize:14, fontWeight:700 }}>📧 Email Digest</div>
              <button onClick={()=>setModal(null)} style={{ background:"transparent", border:"none", color:"rgba(255,255,255,0.4)", cursor:"pointer", fontSize:20, lineHeight:1 }}>×</button>
            </div>
            <div style={{ fontSize:12, color:"rgba(255,255,255,0.35)", ...mono, marginBottom:10 }}>Subject: {activeAnalysis?.emailSubject||"Daily Trading Brief"}</div>
            <textarea readOnly value={emailBody} style={{ width:"100%", height:260, background:"rgba(255,255,255,0.03)", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, padding:14, color:"rgba(255,255,255,0.7)", fontSize:12, fontFamily:"IBM Plex Mono,monospace", lineHeight:1.6, resize:"none", boxSizing:"border-box" }} />
            <div style={{ display:"flex", gap:10, marginTop:14 }}>
              <button onClick={()=>{navigator.clipboard.writeText(emailBody);}} style={{ flex:1, background:"rgba(56,189,248,0.1)", color:"#38BDF8", border:"1px solid rgba(56,189,248,0.2)", borderRadius:8, padding:10, cursor:"pointer", fontSize:13, fontWeight:600 }}>Copy</button>
              <button onClick={()=>window.open(`mailto:?subject=${encodeURIComponent(activeAnalysis?.emailSubject||"Daily Trading Brief")}&body=${encodeURIComponent(emailBody)}`)} style={{ flex:1, background:"rgba(0,255,159,0.1)", color:"#00FF9F", border:"1px solid rgba(0,255,159,0.2)", borderRadius:8, padding:10, cursor:"pointer", fontSize:13, fontWeight:600 }}>Open in Mail</button>
            </div>
          </Card>
        </div>
      )}

      {/* ── SHEETS MODAL ── */}
      {modal==="sheets" && (
        <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.75)",backdropFilter:"blur(6px)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:100,padding:20 }}>
          <Card style={{ maxWidth:560, width:"100%", padding:28 }}>
            <div style={{ display:"flex", justifyContent:"space-between", marginBottom:16 }}>
              <div style={{ fontSize:14, fontWeight:700 }}>📊 Export to Google Sheets</div>
              <button onClick={()=>setModal(null)} style={{ background:"transparent", border:"none", color:"rgba(255,255,255,0.4)", cursor:"pointer", fontSize:20, lineHeight:1 }}>×</button>
            </div>
            <div style={{ fontSize:12, color:"rgba(255,255,255,0.45)", lineHeight:1.8, marginBottom:14 }}>
              1. Download CSV → <strong style={{color:"#fff"}}>sheets.google.com</strong> → File → Import → Upload<br/>
              2. Choose <strong style={{color:"#fff"}}>"Append to current sheet"</strong> to build running log
            </div>
            <textarea readOnly value={csvData} style={{ width:"100%", height:140, background:"rgba(255,255,255,0.02)", border:"1px solid rgba(255,255,255,0.07)", borderRadius:10, padding:12, color:"rgba(255,255,255,0.5)", fontSize:11, fontFamily:"IBM Plex Mono,monospace", resize:"none", boxSizing:"border-box" }} />
            <div style={{ display:"flex", gap:10, marginTop:14 }}>
              <button onClick={()=>navigator.clipboard.writeText(csvData)} style={{ flex:1, background:"rgba(56,189,248,0.1)", color:"#38BDF8", border:"1px solid rgba(56,189,248,0.2)", borderRadius:8, padding:10, cursor:"pointer", fontSize:13, fontWeight:600 }}>Copy CSV</button>
              <button onClick={()=>{ const b=new Blob([csvData],{type:"text/csv"}); const u=URL.createObjectURL(b); const a=document.createElement("a"); a.href=u; a.download="teletrade_history.csv"; a.click(); }} style={{ flex:1, background:"rgba(0,255,159,0.1)", color:"#00FF9F", border:"1px solid rgba(0,255,159,0.2)", borderRadius:8, padding:10, cursor:"pointer", fontSize:13, fontWeight:600 }}>⬇ Download</button>
            </div>
          </Card>
        </div>
      )}

      <div style={{ borderTop:"1px solid rgba(255,255,255,0.04)", padding:"14px 22px", display:"flex", justifyContent:"space-between", marginTop:40 }}>
        <span style={{ fontSize:10, ...mono, color:"rgba(255,255,255,0.12)" }}>TELETRADE INTEL v3.0 — PHASE 2</span>
        <span style={{ fontSize:10, color:"rgba(255,255,255,0.12)" }}>Not financial advice</span>
      </div>
    </div>
  );
}

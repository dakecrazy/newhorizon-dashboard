// Bucket page logic: reads the member's own bucket from the engine server (Cloudflare Tunnel → Mac), Bearer = site JWT.
// Polls every 3s only while the tab is visible. Endpoints (JWT auth, CORS for newhorizon.hk):
//   GET  /api/bucket            {ok, address, running, paused, provisioned, mode, venue, nav, available, upnl, next_bar_ms, min_nav, error,
//                                equity:[[ts,nav]…], trades:[…], stats:{n,win_rate,meanR}, account:{…}, engine:{episodes:[…], streak, halt, n_trades, total_notional, cfg, universe_size, na_ref}}
//   POST /api/bucket/start      {mode:"paper"}      POST /api/bucket/pause      POST /api/bucket/unpause
const BUCKET_API = window.NH_BUCKET_API || "https://trader.newhorizon.hk";
const POLL_MS = 3000;
let bucket = null, pollTimer = null, chart = null, busy = false;

const $ = (id) => document.getElementById(id);
const fmt$ = (v, d = 2) => (v == null || isNaN(v)) ? "—" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtN = (v, d = 1) => (v == null || isNaN(v)) ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtPx = (v) => (v == null || isNaN(v)) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: v >= 1000 ? 1 : v >= 10 ? 2 : 4 });
const sgn = (v) => (v == null || isNaN(v)) ? "—" : (v >= 0 ? "+" : "−") + fmt$(Math.abs(v));
const cls = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "dim");
const ago = (ms) => { if (!ms) return "—"; const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? s + "s ago" : s < 3600 ? Math.round(s / 60) + "m ago" : Math.round(s / 3600) + "h ago"; };
const until = (ms) => { if (!ms) return "—"; const s = Math.max(0, Math.round((ms - Date.now()) / 1000)); return Math.floor(s / 3600) + "h " + String(Math.round((s % 3600) / 60)).padStart(2, "0") + "m"; };
const when = (ms) => ms ? new Date(ms).toISOString().slice(5, 16).replace("T", " ") + " UTC" : "—";

async function api(path, body) {
  const s = memberSession(); if (!s) { location.replace("index.html"); throw new Error("no session"); }
  const r = await fetch(`${BUCKET_API}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${s.token}` }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  if (r.status === 401) { $("bucket-msg").textContent = "Session expired — sign in again."; setTimeout(() => location.replace("index.html"), 1500); throw new Error("401"); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function renderStrip(b) {
  const running = !!b.running, paused = !!b.paused;
  $("eng-state").innerHTML = running ? (paused ? '<span class="livedot paused"></span>Paused' : '<span class="livedot"></span>Running') : '<span class="livedot off"></span>Not running';
  $("eng-state").className = "v sm " + (running ? (paused ? "off" : "on") : "off");
  $("eng-sub").textContent = running ? `next 4h bar in ${until(b.next_bar_ms)} · ${b.mode} · ${b.venue}` : (b.provisioned ? "provisioned · " + (b.mode || "paper") : "not provisioned yet");
  $("nav").textContent = fmt$(b.nav); $("nav-sub").textContent = b.provisioned ? "bucket equity (" + ((b.account || {}).currency || "USD") + ")" : "—";
  $("upnl").textContent = sgn(b.upnl); $("upnl").className = "v " + cls(b.upnl);
  $("upnl-sub").textContent = ((b.engine || {}).episodes || []).length + " open episode" + (((b.engine || {}).episodes || []).length === 1 ? "" : "s");
  $("avail").textContent = fmt$(b.available); $("avail-sub").textContent = "min NAV " + fmt$(b.min_nav, 0) + " to start";
  const btn = $("toggle");
  btn.disabled = busy || !b.provisioned && false;
  if (!b.provisioned) { btn.textContent = "Start engine"; btn.className = "btn"; btn.dataset.act = "start"; }
  else if (!running) { btn.textContent = "Start engine"; btn.className = "btn"; btn.dataset.act = "start"; }
  else if (paused) { btn.textContent = "Resume (open new entries)"; btn.className = "btn"; btn.dataset.act = "unpause"; }
  else { btn.textContent = "Pause engine"; btn.className = "btn ghost"; btn.dataset.act = "pause"; }
}

function renderPositions(b) {
  const eps = (b.engine || {}).episodes || [];
  const tb = $("pos-body"); 
  if (!eps.length) { tb.innerHTML = `<tr><td colspan="12" class="dim" style="text-align:left;padding:14px 0">${b.provisioned ? "No open positions. The engine evaluates entries at each 4h bar close." : "Bucket not started."}</td></tr>`; return; }
  tb.innerHTML = eps.map(e => {
    const lev = e.margin > 0 ? e.notional / e.margin : 0, roi = e.margin > 0 ? e.upnl / e.margin * 100 : 0;
    const nextAdd = [e.a1, e.a2].filter(v => v != null).map(fmtPx).join(" · ") || "—";
    return `<tr><td><b>${e.asset}</b></td><td><span class="side long">LONG</span></td><td>${fmtN(e.notional / e.mark, e.mark >= 1000 ? 4 : 3)} · ${fmt$(e.notional)}</td><td class="mono">${fmtPx(e.pb)}</td><td class="mono">${fmtPx(e.mark)}</td><td class="mono">${fmt$(e.margin)}</td><td>${fmtN(lev, 1)}×</td><td class="mono dim">${fmtPx(e.liq)}</td><td class="mono">${fmtPx(e.stop)}</td><td class="mono dim">${nextAdd}</td><td class="${cls(e.upnl)}">${sgn(e.upnl)}</td><td class="${cls(roi)}">${roi >= 0 ? "+" : "−"}${fmtN(Math.abs(roi), 1)}%</td></tr>`;
  }).join("");
}

function renderTrades(b) {
  const tr = (b.trades || []).slice(0, 12);
  const tb = $("tr-body");
  if (!tr.length) { tb.innerHTML = `<tr><td colspan="10" class="dim" style="text-align:left;padding:14px 0">No closed trades yet.</td></tr>`; return; }
  tb.innerHTML = tr.map(t => `<tr><td><b>${t.asset}</b></td><td class="dim">${when(t.t_exit)}</td><td>${t.k} / ${t.nt}</td><td class="mono">${fmtPx(t.pb)}</td><td class="mono">${fmtPx(t.px)}</td><td class="${cls(t.pnl)}">${sgn(t.pnl)}</td><td class="mono">${fmt$(t.fees)}</td><td class="${cls(t.R)}">${t.R >= 0 ? "+" : "−"}${fmtN(Math.abs(t.R), 2)}</td><td class="dim">${t.reason}</td><td>${t.streak_after}</td></tr>`).join("");
}

function renderStats(b) {
  const eq = b.equity || [], st = b.stats || {};
  let peak = -Infinity, mdd = 0; for (const [, v] of eq) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
  const tr = b.trades || [];
  const gp = tr.filter(t => t.pnl > 0).reduce((a, t) => a + t.pnl, 0), gl = tr.filter(t => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0);
  const acc = b.account || {};
  const cells = [["Closed trades", st.n ?? tr.length], ["Win rate", st.win_rate == null ? "—" : fmtN(st.win_rate * 100, 1) + "%"], ["Mean R", st.meanR == null ? "—" : (st.meanR >= 0 ? "+" : "−") + fmtN(Math.abs(st.meanR), 2)],
    ["Profit factor", gl < 0 ? fmtN(gp / -gl, 2) : "—"], ["Max drawdown", eq.length ? fmtN(mdd * 100, 1) + "%" : "—"], ["Fees paid", acc.fees_paid != null ? fmt$(acc.fees_paid) : fmt$(tr.reduce((a, t) => a + (t.fees || 0), 0))],
    ["Funding", acc.funding_paid != null ? sgn(acc.funding_paid) : "—"], ["Equity points", eq.length]];
  $("stats").innerHTML = cells.map(([k, v]) => `<div><div class="k">${k}</div><div class="v ${typeof v === "string" && v.startsWith("−") ? "neg" : ""}">${v}</div></div>`).join("");
  renderChart(eq);
}

function renderChart(eq) {
  const labels = eq.map(p => new Date(p[0]).toISOString().slice(0, 10)), data = eq.map(p => p[1]);
  if (chart) { chart.data.labels = labels; chart.data.datasets[0].data = data; chart.update("none"); return; }
  chart = new Chart($("eq"), { type: "line", data: { labels, datasets: [{ data, borderColor: "#f5b544", backgroundColor: "rgba(245,181,68,.12)", fill: true, borderWidth: 2, pointRadius: 0, tension: 0.25 }] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => " $" + Number(c.parsed.y).toLocaleString("en-US", { maximumFractionDigits: 2 }) } } },
      scales: { x: { ticks: { color: "rgba(255,255,255,.35)", maxTicksLimit: 6, maxRotation: 0, autoSkip: true }, grid: { color: "rgba(255,255,255,.06)" } }, y: { ticks: { color: "rgba(255,255,255,.35)", callback: v => "$" + (v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + "k" : v) }, grid: { color: "rgba(255,255,255,.06)" } } } } });
}

async function refresh() {
  try {
    bucket = await api("/api/bucket");
    $("bucket-msg").textContent = bucket.error ? "engine: " + bucket.error : "";
    renderStrip(bucket); renderPositions(bucket); renderStats(bucket); renderTrades(bucket);
  } catch (e) { if (String(e.message) !== "401") $("bucket-msg").textContent = "Engine server unreachable: " + e.message; }
}

$("toggle").onclick = async () => {
  if (!bucket || busy) return;
  const act = $("toggle").dataset.act;
  if (act === "start" && !confirm("Start the fixed engine for your bucket?\n\nMode: " + (bucket.mode || "paper") + " · Policy Lab ladder · BTC · ETH\nIt trades only your own account through a trade-only API wallet; it can never withdraw.")) return;
  if (act === "pause" && !confirm("Pause = no new entries and no adds. Open positions keep their stop-loss and time exit.")) return;
  busy = true; $("toggle").disabled = true; $("bucket-msg").textContent = act + "…";
  try { await api("/api/bucket/" + act, act === "start" ? { mode: "paper" } : {}); $("bucket-msg").textContent = ""; await refresh(); }
  catch (e) { $("bucket-msg").textContent = e.message; }
  finally { busy = false; $("toggle").disabled = false; }
};

function startPolling() { if (pollTimer) return; refresh(); pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS); }
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
document.addEventListener("visibilitychange", () => document.hidden ? stopPolling() : startPolling());
startPolling();

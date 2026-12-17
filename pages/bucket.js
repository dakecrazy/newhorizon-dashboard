(() => {   // 独立作用域: 不与页面内联脚本的顶层 const 冲突
// Bucket page logic: reads the member's own bucket from the engine server (Cloudflare Tunnel → Mac), Bearer = site JWT.
// Polls every 3s only while the tab is visible. Endpoints (JWT auth, CORS for newhorizon.hk):
//   GET  /api/bucket            共用: {ok, address, running, paused, provisioned, mode, venue, nav, available, upnl, next_bar_ms, min_nav, error,
//                                 equity:[[ts,nav]…], trades:[…], stats:{…}, account:{…}}
//                              strategy="gengfu" (默认, 更夫): strategy, position:{asset,side,size,notional,entry_px,mark_px,upnl,opened_at,fees,funding},
//                                 signal:{tau,k,p_long,p_short,state:{L,S},raw_target,target,close,next_decision_at,thresholds}, engine:{state,side,last_decided_tau,n_skips,…}
//                              strategy="ladder" (梯子): engine:{episodes:[…], streak, halt, n_trades, cfg, …}, stats:{n,win_rate,meanR}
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
const until = (ms) => { if (!ms) return "—"; const s = Math.max(0, Math.round((ms - Date.now()) / 1000)); const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? h + "h " + String(m).padStart(2, "0") + "m" : m + "m " + String(s % 60).padStart(2, "0") + "s"; };
const when = (ms) => ms ? new Date(ms).toISOString().slice(5, 16).replace("T", " ") + " UTC" : "—";
const isGengfu = (b) => (b.strategy || "gengfu") === "gengfu";   // 未开桶时 status.strategy 为 null → 服务端默认 gengfu
// 引擎的已平仓记录 side 是文本 "LONG"/"SHORT" (gengfu_engine._close_trade), 持仓 position.side 是 ±1; 两种都认。
// (旧代码写 t.side > 0: 文本与数字比较恒为 false → 已平仓的多单一律显示成 SHORT)
const isLong = (s) => (typeof s === "string" ? s.trim().toUpperCase() === "LONG" : Number(s) > 0);

async function api(path, body) {
  const s = memberSession(); if (!s) { location.replace("index.html"); throw new Error("no session"); }
  const r = await fetch(`${BUCKET_API}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${s.token}` }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  if (r.status === 401) { $("bucket-msg").textContent = "Session expired — sign in again."; setTimeout(() => location.replace("index.html"), 1500); throw new Error("401"); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function renderStrip(b) {
  const running = !!b.running, paused = !!b.paused, gf = isGengfu(b), memPaused = paused && b.paused_reason === "membership";
  $("eng-state").innerHTML = running ? (paused ? '<span class="livedot paused"></span>' + (memPaused ? 'Paused — membership expired' : 'Paused') : '<span class="livedot"></span>' + (b.mode === "live" ? "Running live" : "Running")) : '<span class="livedot off"></span>Not running';
  $("eng-state").className = "v sm " + (running ? (paused ? "off" : "on") : "off");
  const strat = gf ? (b.mode === "live" ? '<b class="livetag">LIVE · real money</b>' : "Gengfu · hourly") : "Policy Lab ladder · 4h";
  $("eng-sub").innerHTML = running ? `next decision in ${until(b.next_bar_ms)} · ${strat} · ${b.mode}` : (b.provisioned ? "provisioned · " + strat + " · " + (b.mode || "paper") : "not started yet · " + strat);
  $("nav").textContent = fmt$(b.nav); $("nav-sub").textContent = b.provisioned ? "bucket equity (" + ((b.account || {}).currency || "USD") + ")" : "—";
  $("upnl").textContent = sgn(b.upnl); $("upnl").className = "v " + cls(b.upnl);
  if (gf) {
    const p = b.position;
    $("upnl-sub").textContent = running ? (p ? (p.side > 0 ? "Long " : "Short ") + fmtN(p.size, 4) + " " + p.asset + " · opened " + ago(p.opened_at) : "Flat — no open position") : "—";
  } else $("upnl-sub").textContent = ((b.engine || {}).episodes || []).length + " open episode" + (((b.engine || {}).episodes || []).length === 1 ? "" : "s");
  $("avail").textContent = fmt$(b.available); $("avail-sub").textContent = "min NAV " + fmt$(b.min_nav, 0) + " to start";
  const btn = $("toggle");
  btn.disabled = busy;
  if (!b.provisioned || !running) { btn.textContent = "Start engine"; btn.className = "btn"; btn.dataset.act = "start"; }
  else if (paused) { btn.textContent = memPaused ? "Resume (after renewing membership)" : "Resume (open new positions)"; btn.className = "btn"; btn.dataset.act = "unpause"; }
  else { btn.textContent = "Pause engine"; btn.className = "btn ghost"; btn.dataset.act = "pause"; }
  const sb = $("stop");                                          // 停桶 = 先平仓再停机 (live 需输入 STOP)
  sb.hidden = !b.provisioned; sb.disabled = busy;
  sb.textContent = b.mode === "live" ? "Stop & close position" : "Stop bucket"; sb.className = b.mode === "live" ? "btn danger" : "btn ghost";
}
let note = "", noteUntil = 0;                                    // 操作后的提示要顶住 3 秒一次的轮询, 否则立刻被刷掉
function setNote(text, secs = 30) { note = text || ""; noteUntil = note ? Date.now() + secs * 1000 : 0; $("bucket-msg").textContent = note; }

const P_MAX = 0.6;   // 概率条刻度 0–0.6 (两个头的机会率 rarely 超过 0.6)
function meter(name, p, thr, on) {
  const w = (v) => Math.max(0, Math.min(100, v / P_MAX * 100));
  const st = p == null ? "—" : "p " + fmtN(p, 4) + (p > thr.enter ? " · above enter" : p < thr.exit ? " · below exit" : " · inside band");
  return `<div class="sig-row"><span class="sig-k">${name}</span><div class="meter"><div class="fill${on ? " on" : ""}" style="width:${p == null ? 0 : w(p)}%"></div><i class="mark enter" style="left:${w(thr.enter)}%" title="enter ${fmtN(thr.enter, 4)}"></i><i class="mark exit" style="left:${w(thr.exit)}%" title="exit ${fmtN(thr.exit, 4)}"></i></div><span class="sig-v${on ? " pos" : ""}">${st}${on ? " · in" : ""}</span></div>`;
}
function renderSignal(b) {
  const el = $("signal");
  if (!isGengfu(b) || !b.provisioned) { el.hidden = true; return; }
  el.hidden = false;
  const s = b.signal || {}, thr = s.thresholds || { long: { enter: 0.3232, exit: 0.2716 }, short: { enter: 0.3526, exit: 0.3111 } }, st = s.state || {};
  const tgt = s.target; const tgtTxt = tgt == null ? "—" : tgt > 0 ? "+1 long" : tgt < 0 ? "−1 short" : "0 flat";
  const skipped = (b.engine || {}).n_skips || 0;
  const warm = b.warming_up ? `Warming up: replaying the last ${b.warm_hours || 60 * 24} hours to recover the model's current state — ${((b.warm_progress || {}).done || 0)}/${((b.warm_progress || {}).total || b.warm_hours || "…")}. No orders until this finishes.` : "";
  el.innerHTML = meter("Long head", s.p_long, thr.long, !!st.L) + meter("Short head", s.p_short, thr.short, !!st.S) +
    `<div class="sig-meta">${warm ? warm + "<br>" : ""}${s.tau ? "Decided " + when(s.tau_ms || Date.parse(s.tau)) + " (phase " + s.k + ") · model " + (s.raw_target > 0 ? "+1" : s.raw_target < 0 ? "−1" : "0") + " → target " + tgtTxt + (b.paused && tgt !== s.raw_target ? " (pause gate)" : "") : "No decision yet — first one at the next full hour (+90s)"} · next decision in ${until(b.next_bar_ms)}${skipped ? " · " + skipped + " skipped (data)" : ""}${b.warm_start === "failed" ? " · warm-up failed (started from a flat state)" : ""}</div>`;
}

// 服务端的错误 → 页面语言 (Mac 端日志/文案是中文, 页面是英文)
function friendly(e) {
  const m = String(e && e.message || e);
  if (/暂时不可达|稍后/.test(m)) return "Exchange API temporarily unreachable — wait a minute and press Start again.";
  if (/NAV .*< 最小/.test(m)) return "Bucket equity is below the $1,000 minimum.";
  if (/非会员|无权开桶/.test(m)) return "Membership required to start a bucket.";
  if (/会员复检/.test(m)) return "Membership check is unavailable right now — try again in a minute.";
  if (/已在跑 strategy|换策略/.test(m)) return "This bucket already runs another strategy — stop it before switching.";
  if (/会员已到期/.test(m)) return "Membership expired — extend it (10 NEU / 30 days, see the membership card above), then press Resume.";
  if (/桶未开通/.test(m)) return "There is no bucket to stop.";
  if (/平仓失败|未能平仓|close failed/i.test(m)) return "The position could NOT be closed — the engine is still running and still managing it. Try again, or pause instead.";
  if (/live 开桶失败/.test(m)) return "Could not start the live bucket: " + m.slice(0, 120);
  if (/已有 .*桶在跑|停桶|mode 不可热切/.test(m)) return "A bucket of the other mode is already running for this address — stop it first (paper and live cannot run at the same time).";
  if (/未对该地址开放/.test(m)) return "Live trading is not open for your account yet.";
  if (/还没有 agent key|先 POST \/api\/bucket\/agent/.test(m)) return "Create the API wallet first.";
  if (/agent 未授权/.test(m)) return "The API wallet is not approved yet — approve it in your wallet first.";
  if (/没有待签名|已过期/.test(m)) return "That approval request expired — press Approve again.";
  if (/confirm=/.test(m)) return "Confirmation word missing — type LIVE.";
  if (/agent 私钥解密失败/.test(m)) return "The API wallet key could not be read — create it again.";
  if (/Strategy|strategy ∈/i.test(m)) return "Unknown strategy.";
  return m;
}

const HEADS = {
  gengfu: ["Asset", "Side", "Size · notional", "Entry", "Mark", "Leverage", "uPnL", "ROI", "Opened", "Next decision"],
  ladder: ["Asset", "Side", "Size · notional", "Entry", "Mark", "Margin", "Leverage", "Liq. price", "Stop-loss", "Next add", "uPnL", "ROI"],
};
function renderPositions(b) {
  const gf = isGengfu(b), head = HEADS[gf ? "gengfu" : "ladder"], tb = $("pos-body");
  $("pos-head").innerHTML = "<tr>" + head.map(h => `<th>${h}</th>`).join("") + "</tr>";
  $("pos-note-ladder").hidden = gf; $("pos-note-gengfu").hidden = !gf;
  if (gf) {
    const p = b.position;
    if (!p) { tb.innerHTML = `<tr><td colspan="${head.length}" class="dim" style="text-align:left;padding:14px 0">${b.provisioned ? "Flat. The model decides every hour; a position opens only when a head crosses its entry threshold." : "Bucket not started."}</td></tr>`; return; }
    const roi = p.notional > 0 ? p.upnl / p.notional * 100 : 0, up = (p.fees || 0) + (p.funding || 0);
    tb.innerHTML = `<tr><td><b>${p.asset}</b></td><td><span class="side ${p.side > 0 ? "long" : "short"}">${p.side > 0 ? "LONG" : "SHORT"}</span></td><td>${fmtN(p.size, 4)} · ${fmt$(p.notional)}</td><td class="mono">${fmtPx(p.entry_px)}</td><td class="mono">${fmtPx(p.mark_px)}</td><td>1.0×</td><td class="${cls(p.upnl)}">${sgn(p.upnl)}</td><td class="${cls(roi)}">${roi >= 0 ? "+" : "−"}${fmtN(Math.abs(roi), 2)}%</td><td class="dim">${ago(p.opened_at)}</td><td class="dim">${until(b.next_bar_ms)}</td></tr>`;
    return;
  }
  const eps = (b.engine || {}).episodes || [];
  if (!eps.length) { tb.innerHTML = `<tr><td colspan="${head.length}" class="dim" style="text-align:left;padding:14px 0">${b.provisioned ? "No open positions. The engine evaluates entries at each 4h bar close." : "Bucket not started."}</td></tr>`; return; }
  tb.innerHTML = eps.map(e => {
    const lev = e.margin > 0 ? e.notional / e.margin : 0, roi = e.margin > 0 ? e.upnl / e.margin * 100 : 0;
    const nextAdd = [e.a1, e.a2].filter(v => v != null).map(fmtPx).join(" · ") || "—";
    return `<tr><td><b>${e.asset}</b></td><td><span class="side long">LONG</span></td><td>${fmtN(e.notional / e.mark, e.mark >= 1000 ? 4 : 3)} · ${fmt$(e.notional)}</td><td class="mono">${fmtPx(e.pb)}</td><td class="mono">${fmtPx(e.mark)}</td><td class="mono">${fmt$(e.margin)}</td><td>${fmtN(lev, 1)}×</td><td class="mono dim">${fmtPx(e.liq)}</td><td class="mono">${fmtPx(e.stop)}</td><td class="mono dim">${nextAdd}</td><td class="${cls(e.upnl)}">${sgn(e.upnl)}</td><td class="${cls(roi)}">${roi >= 0 ? "+" : "−"}${fmtN(Math.abs(roi), 1)}%</td></tr>`;
  }).join("");
}

const TR_HEADS = {
  gengfu: ["Asset", "Side", "Opened", "Closed", "Entry", "Exit", "Notional", "PnL", "Fees", "Funding", "Reason"],
  ladder: ["Asset", "Exit", "k / nt", "Avg entry", "Exit price", "PnL", "Fees", "R", "Reason", "Streak"],
};
const REASON = { SIGNAL_EXIT: "exit signal", FLIP: "flip", PAUSE_EXIT: "exit signal (paused)", STOP: "stop", EXPIRY: "time exit", LIQ: "liquidation" };
function renderTrades(b) {
  const gf = isGengfu(b), head = TR_HEADS[gf ? "gengfu" : "ladder"], tb = $("tr-body");
  $("tr-head").innerHTML = "<tr>" + head.map(h => `<th>${h}</th>`).join("") + "</tr>";
  const tr = (b.trades || []).slice(0, 12);
  if (!tr.length) { tb.innerHTML = `<tr><td colspan="${head.length}" class="dim" style="text-align:left;padding:14px 0">No closed trades yet.</td></tr>`; return; }
  if (gf) {
    tb.innerHTML = tr.map(t => `<tr><td><b>${t.asset}</b></td><td><span class="side ${isLong(t.side) ? "long" : "short"}">${isLong(t.side) ? "LONG" : "SHORT"}</span></td><td class="dim">${when(t.t_open)}</td><td class="dim">${when(t.t_close)}</td><td class="mono">${fmtPx(t.entry_px)}</td><td class="mono">${fmtPx(t.exit_px)}</td><td class="mono">${fmt$(t.notional, 0)}</td><td class="${cls(t.pnl)}">${sgn(t.pnl)}</td><td class="mono">${fmt$(t.fees)}</td><td class="mono">${fmt$(t.funding)}</td><td class="dim">${REASON[t.reason] || t.reason || "—"}</td></tr>`).join("");
    return;
  }
  tb.innerHTML = tr.map(t => `<tr><td><b>${t.asset}</b></td><td class="dim">${when(t.t_exit)}</td><td>${t.k} / ${t.nt}</td><td class="mono">${fmtPx(t.pb)}</td><td class="mono">${fmtPx(t.px)}</td><td class="${cls(t.pnl)}">${sgn(t.pnl)}</td><td class="mono">${fmt$(t.fees)}</td><td class="${cls(t.R)}">${t.R >= 0 ? "+" : "−"}${fmtN(Math.abs(t.R), 2)}</td><td class="dim">${REASON[t.reason] || t.reason || "—"}</td><td>${t.streak_after}</td></tr>`).join("");
}

function renderStats(b) {
  const eq = b.equity || [], st = b.stats || {}, gf = isGengfu(b), tr = b.trades || [];
  let peak = -Infinity, mdd = 0; for (const [, v] of eq) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
  const gp = tr.filter(t => t.pnl > 0).reduce((a, t) => a + t.pnl, 0), gl = tr.filter(t => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0);
  const acc = b.account || {};
  const fees = acc.fees_paid != null ? acc.fees_paid : tr.reduce((a, t) => a + (t.fees || 0), 0);
  const funding = acc.funding_paid != null ? acc.funding_paid : tr.reduce((a, t) => a + (t.funding || 0), 0);
  const cells = gf
    ? [["Closed trades", st.n ?? tr.length], ["Win rate", st.win_rate == null ? "—" : fmtN(st.win_rate * 100, 1) + "%"], ["Mean PnL", st.mean_pnl == null ? "—" : sgn(st.mean_pnl)], ["Net PnL", tr.length ? sgn(tr.reduce((a, t) => a + (t.pnl || 0), 0)) : "—"],
       ["Profit factor", gl < 0 ? fmtN(gp / -gl, 2) : "—"], ["Max drawdown", eq.length ? fmtN(mdd * 100, 1) + "%" : "—"], ["Fees paid", fmt$(fees)], ["Funding", sgn(funding)]]
    : [["Closed trades", st.n ?? tr.length], ["Win rate", st.win_rate == null ? "—" : fmtN(st.win_rate * 100, 1) + "%"], ["Mean R", st.meanR == null ? "—" : (st.meanR >= 0 ? "+" : "−") + fmtN(Math.abs(st.meanR), 2)],
       ["Profit factor", gl < 0 ? fmtN(gp / -gl, 2) : "—"], ["Max drawdown", eq.length ? fmtN(mdd * 100, 1) + "%" : "—"], ["Fees paid", fmt$(fees)], ["Funding", acc.funding_paid != null ? sgn(acc.funding_paid) : "—"], ["Equity points", eq.length]];
  $("stats").innerHTML = cells.map(([k, v]) => `<div><div class="k">${k}</div><div class="v ${typeof v === "string" && v.startsWith("−") ? "neg" : (typeof v === "string" && v.startsWith("+") ? "pos" : "")}">${v}</div></div>`).join("");
  renderChart(eq);
}

function renderChart(eq) {
  const labels = eq.map(p => new Date(p[0]).toISOString().slice(0, 10)), data = eq.map(p => p[1]);
  if (chart) { chart.data.labels = labels; chart.data.datasets[0].data = data; chart.update("none"); return; }
  chart = new Chart($("eq"), { type: "line", data: { labels, datasets: [{ data, borderColor: "#f5b544", backgroundColor: "rgba(245,181,68,.12)", fill: true, borderWidth: 2, pointRadius: 0, tension: 0.25 }] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => " $" + Number(c.parsed.y).toLocaleString("en-US", { maximumFractionDigits: 2 }) } } },
      scales: { x: { ticks: { color: "rgba(255,255,255,.35)", maxTicksLimit: 6, maxRotation: 0, autoSkip: true }, grid: { color: "rgba(255,255,255,.06)" } }, y: { ticks: { color: "rgba(255,255,255,.35)", callback: v => "$" + (v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + "k" : v) }, grid: { color: "rgba(255,255,255,.06)" } } } } });
}

// ---- Live: 授权 trade-only API wallet (agent) + 开 live 桶 ----
const WC_PROJECT_ID = "5f82a195ab3705e2d48293bf139ace76";
if (typeof WCSUB === "undefined") {   // wcsub.js 万一没加载出来 (网络): 最小兜底, 不能让授权流程因为缺一个工具函数而报 ReferenceError
  window.WCSUB = {
    async ensureSubscribed(p) { try { const t = p.session && p.session.topic, sub = p.client.core.relayer.subscriber; if (t && !(sub.topics || []).includes(t)) await p.client.core.relayer.subscribe(t); return true; } catch (e) { return false; } },
    ready(p) { return this.ensureSubscribed(p); },
    requestWithRetry(send, args, o) { const call = typeof send === "function" ? send : () => send.request(args); return this.withTimeout(call(), (o && o.timeoutMs) || 120000, "wallet-timeout"); },
    withTimeout: (pr, ms, label) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]),
  };
}
const WC_SIGN_TIMEOUT_MS = 120000;                 // 钱包 2 分钟没应答就明确告诉用户 (而不是一直 "Approve the API wallet…")
let wcProvider = null;                             // 本页唯一的 WalletConnect 实例 (见 signTypedData)
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "—");
const sameAddr = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
// 签名通道: ① 电脑装了 MetaMask 插件 → 插件弹窗 (必要时先弹"连接"确认) ② 否则走登录时的 WalletConnect 会话 → 请求推到手机钱包
async function signTypedData(address, typed, onStatus) {
  const json = JSON.stringify(typed);
  const inj = window.ethereum && window.ethereum.request ? window.ethereum : null;
  // 用哪条通道签名 = 登录用的是哪条通道。两条通道背后可能是不同的钱包 / 账户 (例: 电脑装了 MetaMask 插件, 但用户是点「Scan with phone instead」
  // 用手机扫码登录的 → 插件里根本没有登录地址, 却优先用插件 → 误报「账户不对」)
  const ch = localStorage.getItem("loginChannel");
  let viaInj = ch === "injected" || (!ch && !!inj);       // 旧登录没记通道: 先看插件里有没有登录地址, 没有就不碰插件
  let accs = [];
  if (viaInj && inj) { try { accs = (await inj.request({ method: "eth_accounts" })) || []; } catch (e) { accs = []; } }
  if (viaInj && inj && !accs.some((a) => sameAddr(a, address)) && !ch) viaInj = false;
  if (viaInj && inj) {
    // MetaMask (尤其手机端内置浏览器) 要求「钱包当前网络 = 签名内容里的链」, 且账户授权按网络分别记 → 先切到那条链, 再确认账户
    const hex = "0x" + BigInt(sigChainId(typed).split(":")[1]).toString(16);
    if (onStatus) onStatus("Switching the wallet to " + chainName(sigChainId(typed)) + " (the network the approval is signed on)…");
    try { await WCSUB.withTimeout(inj.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }), 25000, "switch-timeout"); }
    catch (e1) { if (KNOWN_CHAINS[hex] && e1 && (e1.code === 4902 || e1.code === -32603)) { try { await WCSUB.withTimeout(inj.request({ method: "wallet_addEthereumChain", params: [KNOWN_CHAINS[hex]] }), 40000, "add-timeout"); } catch (e2) {} } }
    try { accs = (await inj.request({ method: "eth_accounts" })) || []; } catch (e) { accs = []; }   // 换网络后重新读账户
    if (!accs.some((a) => sameAddr(a, address))) {                  // 这个网络上本站还没连过 → 让钱包弹"连接"确认
      if (onStatus) onStatus("Connecting to the wallet on " + chainName(sigChainId(typed)) + "…");
      try { accs = (await inj.request({ method: "eth_requestAccounts" })) || []; }
      catch (e) { throw wcErr("wallet-rejected", e); }
    }
    const acc = accs.find((a) => sameAddr(a, address));
    if (!acc) throw new Error("wrong-account");                     // 插件当前选的是别的账户
    if (onStatus) onStatus("Confirm the signature in the MetaMask window…");
    try { return await WCSUB.withTimeout(inj.request({ method: "eth_signTypedData_v4", params: [acc, json] }), WC_SIGN_TIMEOUT_MS, "wallet-timeout"); }
    catch (e) { throw (String(e && e.message) === "wallet-timeout") ? new Error("wallet-timeout") : wcErr("wallet-rejected", e); }
  }
  // 扫码 / 手机登录留下的 WalletConnect 会话: 请求经中继推到手机钱包 (和登录签名同一条通道)。
  // 本页只 init 一个实例并复用: 每次点击都新建实例会和上一个实例共用存储、互相干扰, 应答全部丢失 (实测)。
  if (!wcProvider) {
    const { default: UniversalProvider } = await import("./wc.js");
    wcProvider = await UniversalProvider.init({ projectId: WC_PROJECT_ID, chains: [WC_DEFAULT_CHAIN], metadata: { name: "newhorizon", description: "newhorizon membership", url: "https://newhorizon.hk", icons: [] } });
  }
  const p = wcProvider;
  const mobile = isMobileLike();
  // MetaMask 手机端按「签名内容里写的那条链」核对账户权限, 并要求请求就发在那条链上 (RPCMethodMiddleware.ts: chainId = data.domain.chainId)
  // → 链从签名内容里读, 不写死: 主网 42161 (Arbitrum One), 测试网 421614 (Arbitrum Sepolia)
  const CHAIN = sigChainId(typed);
  const covers = () => { const ns = p.session && p.session.namespaces && p.session.namespaces.eip155; return !!(ns && (ns.chains || []).some((c) => String(c).toLowerCase() === CHAIN)); };
  let relinked = false;                              // 本次点击里是否已经重新扫码过 (不重复弹码)
  if (!p.session || !covers()) {                       // 没有会话, 或这条连接没覆盖签名所在的链 → 丢弃旧会话、重新扫码 (新会话把它带上)
    if (mobile) throw new Error("no-wallet-session");
    if (onStatus) onStatus(p.session
      ? "This wallet link was approved without " + chainName(CHAIN) + " — the network the approval is signed on. Scan the QR code with MetaMask on your phone to re-link (approve the network when asked); the approval signature follows right after."
      : "No wallet session on this device — scan the QR code with MetaMask on your phone to link it.");
    await reLinkWallet(p, [CHAIN]); relinked = true;
    // 钱包批准连接时可能不给这条链 (实测: MetaMask 手机端默认隐藏测试网, 扫码后只给了 Arbitrum One) → 明说, 不再反复弹码
    if (!covers()) throw wcErr("chain-not-granted", { message: chainName(CHAIN) });
  }
  const ARGS = { method: "eth_signTypedData_v4", params: [address, json] };
  const send = () => p.client.request({ topic: p.session.topic, chainId: CHAIN, request: ARGS });   // 显式发在签名内容里的那条链上
  const firstMs = 16000;                       // 第一轮只等 16 秒 (每 8 秒重发一次): 无应答就判定会话失效, 直接走重新扫码
  // 恢复出来的会话没有订阅会话话题 → 先补订, 否则请求发得出去、应答回不来
  if (!(await WCSUB.ensureSubscribed(p))) throw new Error(mobile ? "wc-not-ready" : "wallet-not-ready");
  if (onStatus) onStatus(mobile ? "Opening MetaMask — approve the signature there." : "Signature request sent to your phone — open MetaMask on the phone you signed in with and approve it (WalletConnect does not push a notification).");
  const r1 = WCSUB.requestWithRetry(send, null, { timeoutMs: firstMs });
  if (mobile) setTimeout(openMetaMaskApp, 900);                   // 手机: 请求经中继发出后把 MetaMask 带到前台
  try { return await WCSUB.withTimeout(r1, firstMs + 1000, "wallet-timeout"); }
  catch (e) {
    const m = String(e && e.message);
    if (m === "wallet-timeout") {                     // 第一轮 16 秒无应答: 这条登录会话多半在钱包端已经不存在 → 丢弃旧会话、重新扫码 (在同一个实例上)
      if (mobile) throw new Error("wallet-timeout");
      if (onStatus) onStatus("No response from your wallet — the login session is probably stale. Scan the QR code with MetaMask on your phone to re-link; the approval signature follows right after.");
    } else {                                          // 钱包 / SDK 明确拒绝
      // 「must provide (a permitted) Ethereum address」= 钱包在签名所在的链上没给本站任何账户 (MetaMask 手机端按链分别记权限) → 同样走重新扫码
      if (relinked || !/request\(\) (method|chainId)|active chainId|must provide (an? )?(permitted )?Ethereum address/i.test(errDetail(e)) || mobile) throw wcErr("wallet-rejected", e);   // 已经重连过一次 / 用户拒绝 / 其它原因: 把真实原因报出来, 不再弹码
      // 这条会话没有授权这类请求 / 这条链 (钱包批准连接时没带上) → 重新扫码配对后再发一次
      if (onStatus) onStatus("The wallet has not granted this site your account on " + chainName(CHAIN) + " (the network the approval is signed on). Scan the QR code with MetaMask on your phone to re-link (approve the network when asked); the approval signature follows right after.");
    }
  }
  await reLinkWallet(p, [CHAIN]);
  if (!covers()) throw wcErr("chain-not-granted", { message: chainName(CHAIN) });
  if (!(await WCSUB.ensureSubscribed(p))) throw new Error("wallet-not-ready");
  if (onStatus) onStatus("Wallet re-linked — approve the signature on your phone.");
  try { return await WCSUB.withTimeout(WCSUB.requestWithRetry(send, null, { timeoutMs: WC_SIGN_TIMEOUT_MS }), WC_SIGN_TIMEOUT_MS + 1000, "wallet-timeout"); }
  catch (e) { throw (String(e && e.message) === "wallet-timeout") ? new Error("wallet-timeout") : wcErr("wallet-rejected", e); }
}
// 把钱包 / SDK 回的错误压成一行可读文本, 附在卡片报错后 (远程排查全靠它: "拒绝"有几十种原因)
function errDetail(e) {
  try {
    if (!e) return "";
    const parts = [];
    if (e.code !== undefined) parts.push("code=" + e.code);
    if (e.message) parts.push(String(e.message).slice(0, 220));
    if (e.context && typeof e.context === "object") parts.push(JSON.stringify(e.context).slice(0, 200));
    if (e.data && typeof e.data === "object") parts.push(JSON.stringify(e.data).slice(0, 200));
    if (!parts.length) parts.push(String(e).slice(0, 220));
    return parts.join(" | ");
  } catch (x) { return String(e).slice(0, 200); }
}
function wcErr(tag, e) { const err = new Error(tag); err.detail = e ? errDetail(e) : ""; return err; }
// 丢弃全部旧会话, 在同一个 provider 实例上重新配对并显示二维码 (手机 MetaMask: 菜单 → Scan QR code → 批准连接; 钱包会顺带请用户批准 chains 里的网络)
async function reLinkWallet(p, chains) {
  for (const s of (p.client && p.client.session && p.client.session.getAll ? p.client.session.getAll() : [])) {
    try { await WCSUB.withTimeout(Promise.resolve(p.disconnect({ topic: s.topic })), 3000, "disconnect-timeout"); }
    catch (e) { console.warn("WC disconnect", e); }
  }
  const onUri = (uri) => { showQr(uri); };
  p.on("display_uri", onUri);
  try { await WCSUB.withTimeout(p.connect({ namespaces: relinkNamespaces(chains) }), 300000, "pair-timeout"); }
  catch (e) { throw new Error(String(e && e.message) === "pair-timeout" ? "no-wallet-session" : "wc-not-ready"); }
  finally { try { if (p.off) p.off("display_uri", onUri); } catch (e) {} hideQr(); }
}
const WC_DEFAULT_CHAIN = 42161;                      // Arbitrum One — Hyperliquid 主网签名所在的链 (测试网 421614, 按签名内容自动补连)
function relinkNamespaces(chains) {
  return { eip155: { methods: ["personal_sign", "eth_signTypedData", "eth_signTypedData_v4", "net_version"], chains: (chains && chains.length ? chains : ["eip155:" + WC_DEFAULT_CHAIN]).slice(), events: ["chainChanged", "accountsChanged"], accounts: [] } };
}
// 签名内容里写的那条链 (typed_data.domain.chainId) → "eip155:<id>"。钱包按它核对账户权限、也要求请求发在它上面, 所以一切以它为准。
function sigChainId(typed) {
  let c = typed && typed.domain && typed.domain.chainId;
  if (typeof c === "string") c = /^0x/i.test(c) ? parseInt(c, 16) : Number(c);
  return "eip155:" + Number(c);
}
const CHAIN_NAMES = { "eip155:42161": "Arbitrum One", "eip155:421614": "Arbitrum Sepolia" };
const chainName = (caip) => CHAIN_NAMES[caip] || caip;
// 钱包里还没加这条网络时, wallet_addEthereumChain 用的参数 (只列我们用得到的两条)
const KNOWN_CHAINS = {
  "0xa4b1": { chainId: "0xa4b1", chainName: "Arbitrum One", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://arb1.arbitrum.io/rpc"], blockExplorerUrls: ["https://arbiscan.io"] },
  "0x66eee": { chainId: "0x66eee", chainName: "Arbitrum Sepolia", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://sepolia-rollup.arbitrum.io/rpc"], blockExplorerUrls: ["https://sepolia.arbitrum.io"] },
};
async function showQr(uri) {
  const p = wcProvider;                                             // 先等网页连上钱包中继再出码 (否则扫得太快, 连接请求在网页订阅前到达而丢失)
  for (let i = 0; i < 80 && p && p.client && p.client.core && !p.client.core.relayer.connected; i++) await new Promise((r) => setTimeout(r, 100));
  let ov = document.getElementById("wc-qr");
  if (!ov) {
    ov = document.createElement("div"); ov.id = "wc-qr";
    ov.innerHTML = '<div class="wc-card"><div class="wc-t">Scan with MetaMask</div><img id="wc-qr-img" alt="WalletConnect QR code"><div class="wc-s">Open MetaMask on your phone → menu → Scan QR code, then approve the connection. The approval signature follows right after.</div><button id="wc-qr-x" type="button">Close</button></div>';
    const st = document.createElement("style");
    st.textContent = "#wc-qr{position:fixed;inset:0;z-index:50;background:rgba(0,0,0,.78);display:flex;align-items:center;justify-content:center;padding:20px}#wc-qr .wc-card{background:#0b0b0d;border:1px solid rgba(255,255,255,.14);border-radius:16px;padding:24px 24px 18px;text-align:center;max-width:320px;width:100%}#wc-qr .wc-t{font-size:16px;font-weight:600;margin-bottom:14px}#wc-qr img{width:248px;height:248px;image-rendering:pixelated;background:#fff;border-radius:8px;padding:6px}#wc-qr .wc-s{font-size:13px;color:rgba(255,255,255,.6);line-height:1.5;margin:12px 0 14px}#wc-qr button{background:transparent;border:1px solid rgba(255,255,255,.3);color:#fff;font:inherit;font-size:13px;padding:8px 14px;border-radius:8px;cursor:pointer}";
    document.head.appendChild(st); document.body.appendChild(ov);
    ov.querySelector("#wc-qr-x").onclick = hideQr;
  }
  const { qrcode } = await import("./qr.js");
  const qr = qrcode(0, "M"); qr.addData(uri); qr.make();
  ov.querySelector("#wc-qr-img").src = qr.createDataURL(8, 8);
}
function hideQr() { const ov = document.getElementById("wc-qr"); if (ov) ov.remove(); }
// 远程排查用的一行诊断 (报错时附在卡片里, 用户原样转给我即可)
function wcDiag() {
  try {
    const p = wcProvider; if (!p || !p.client) return "[diag: no wallet link on this page]";
    const r = p.client.core.relayer, sub = r.subscriber, t = p.session && p.session.topic;
    const ns = p.session && p.session.namespaces && p.session.namespaces.eip155, ms = (ns && ns.methods) || [];
    return "[diag relay=" + (r.connected ? 1 : 0) + " session=" + (t ? 1 : 0) + " subscribed=" + (t && (sub.topics || []).includes(t) ? 1 : 0) + " topic=" + (t ? t.slice(0, 8) : "-")
      + " methods=" + ms.length + " typed=" + (ms.includes("eth_signTypedData_v4") ? 1 : 0) + " chains=" + ((ns && ns.chains) || []).map((c) => String(c).split(":").pop()).join("/") + " accounts=" + ((ns && ns.accounts) || []).length + "]";
  } catch (e) { return "[diag error]"; }
}
const isMobileLike = () => /Android|iPhone|iPad|iPod|Mobile/.test(navigator.userAgent) || (navigator.maxTouchPoints || 0) > 1;
function openMetaMaskApp() {   // 与登录页 app.js 同一做法: 用真实 <a> 点击做跳转
  const universal = "https://metamask.app.link/";
  const href = /Android/.test(navigator.userAgent) ? "intent://#Intent;package=io.metamask;scheme=metamask;S.browser_fallback_url=" + encodeURIComponent(universal) + ";end" : universal;
  const a = document.createElement("a"); a.href = href; a.rel = "noopener"; a.style.display = "none"; document.body.appendChild(a); a.click(); a.remove();
}
function walletErrorText(e) {
  const m = String(e && e.message || e);
  if (m === "no-wallet-session") return "No wallet session on this device — sign in again with the MetaMask account you want to link, then press Approve.";
  if (m === "wallet-not-ready") return "The wallet channel could not be set up (wallet relay not reachable yet). Check the network / proxy, wait a few seconds, then press Approve again.";
  if (m === "wallet-timeout") return "No response from your wallet. Open MetaMask on the phone you signed in with (keep it on screen), wait a few seconds, then press Approve again.";
  if (m === "wc-not-ready") return "Could not reach the wallet relay — check the network / proxy and press Approve again.";
  if (m === "wallet-rejected") return "Rejected in the wallet" + (e && e.detail ? " — " + String(e.detail).replace(/[.\s]+$/, "") : "") + ".";
  if (m === "chain-not-granted") return "Your wallet connected without " + (e && e.detail ? e.detail : "the network") + " — the network this approval is signed on — so the signature cannot be sent. (MetaMask mobile hides test networks by default; turn on “Show test networks” in its network selector, then press Approve again and make sure " + (e && e.detail ? e.detail : "that network") + " is included when you scan.)";
  if (m === "wrong-account") return "The MetaMask browser extension is on a different account — switch the extension to the account you signed in with (" + short(memberSession() && memberSession().address) + "), then press Approve again.";
  return friendly(e);
}
function renderLive(b) {
  const card = $("live-card"); if (!card) return;
  const L = b.live || {}, runningLive = !!b.running && b.mode === "live";
  card.hidden = !L.allowed;                       // 未进白名单的访客完全看不到这张卡 (对会员开放 live 之前不做任何公开表述)
  if (!L.allowed) return;
  $("live-state").innerHTML = !L.agent_address ? '<span class="livedot off"></span>No API wallet yet'
    : L.approved == null ? '<span class="livedot paused"></span>API wallet ' + short(L.agent_address) + ' — checking approval with Hyperliquid…'
    : !L.approved ? '<span class="livedot paused"></span>API wallet ' + short(L.agent_address) + ' created — not approved yet'
    : '<span class="livedot"></span>API wallet approved · account equity ' + (L.account_equity == null ? "—" : fmt$(L.account_equity, 0)) + (L.account_available != null && L.account_equity != null && Math.abs(L.account_available - L.account_equity) >= 0.5 ? " · available " + fmt$(L.account_available, 0) : "")
      + (L.account_equity != null && L.account_equity < (L.min_nav || 1000) ? ' <span class="neg">(below the ' + fmt$(L.min_nav, 0) + ' minimum)</span>' : "")
      // 账户模式 (交易所 userAbstraction): 统一账户 = 现货 USDC 直接作永续保证金; 标准账户 = 两个池子, 现货 USDC 不计入权益
      + ((L.account_mode === "default" || L.account_mode === "disabled") ? " · perps wallet" + ((L.spot_usdc || 0) > 0 ? ' <span class="dim">(+' + fmt$(L.spot_usdc, 0) + " USDC in spot, not counted)</span>" : "") : (L.account_mode ? " · unified account" : ""));
  $("live-detail").innerHTML = (L.testnet ? '<b class="badge">TESTNET</b> · ' : "") + 'model ' + (L.model_sha || "—") + ((L.model_train_end || (b.engine || {}).model_train_end) ? " (trained to " + String(L.model_train_end || (b.engine || {}).model_train_end).slice(0, 10) + ")" : "") +
    " · BTC only · 1× isolated · notional ≤ 1.05× equity per order · ≤ 2 orders per hour" +
    (runningLive ? " · <b>RUNNING WITH REAL MONEY</b>" : "") + (L.error && L.agent_address && !/^role=missing/.test(String(L.error)) ? " · " + L.error : "") + (L.risk_warn ? "<br><b class=\"neg\">⚠ " + L.risk_warn + "</b>" : "");
  $("live-create").hidden = !L.allowed || !!L.agent_address;
  $("live-approve").hidden = !L.allowed || !L.agent_address || L.approved !== false;
  // 三步各露一个按钮: 没有 agent → Create; 有 agent 未授权 → Approve; 已授权 → Start live engine (权益不足时禁用并说明)
  // approved == null (交易所接口没应答, 没查到 ≠ 未授权): 不露 Approve (授权记录一直在, 不诱导重复签名), 状态行显示「正在核对」
  $("live-start").hidden = !L.allowed || runningLive || L.approved !== true;
  $("live-start").disabled = !!L.allowed && !L.live_open;
  $("live-start").textContent = L.agent_address && L.approved == null ? "Verifying approval…" : L.agent_address && !L.approved ? "Approve first" : (L.account_equity != null && L.account_equity < (L.min_nav || 1000) ? "Below " + fmt$(L.min_nav, 0) + " minimum" : "Start live engine");
}
// Live 卡片里的操作反馈: 必须写在卡片内 (按钮就在眼前), 不能只写在页面上方的全局提示行 —— 用户滚到卡片处点按钮时那一行在视野之外
function liveMsg(text, kind) {
  const el = document.getElementById("live-msg"); if (!el) return;
  el.textContent = text || ""; el.className = "live-msg" + (kind ? " " + kind : ""); el.hidden = !text;
}
async function liveAction(fn) {
  busy = true;
  try { const n = await fn(); liveMsg(typeof n === "string" ? n : "", "ok"); await refresh(); setNote(typeof n === "string" ? n : "", 45); }
  catch (e) { const t = walletErrorText(e) + " " + wcDiag(); liveMsg(t, "err"); setNote(t, 90); refresh().catch(() => {}); }   // 先把原因写出来再后台刷新 (刷新要等引擎联网, 不能让报错跟着等)
  finally { busy = false; }
}
$("live-create").onclick = () => liveAction(() => api("/api/bucket/agent", {}));
$("live-approve").onclick = () => liveAction(async () => {
  const s = memberSession(); if (!s) return;
  const step = (t) => { liveMsg(t); setNote(t, 180); };
  step("Preparing the approval message…");
  const r = await api("/api/bucket/agent", {});                       // 幂等: 返回待签名的 typed_data
  const sig = await signTypedData(s.address, r.approve_typed_data, step);   // 过程中逐步告诉用户去哪里确认
  step("Submitting the approval to Hyperliquid…");
  const a = await api("/api/bucket/agent/approve", { signature: sig });
  if (!a.ok) return "Approval not confirmed: " + ((a.raw && a.raw.response) || a.error || "unknown");   // 未入金时 HL 会在这里拒绝
  return "API wallet approved.";
});
$("live-start").onclick = () => liveAction(async () => {
  const typed = prompt("This starts the engine with REAL money from your Hyperliquid account.\n\nGengfu · BTC only · 1× isolated · trade-only API wallet (it can never withdraw).\n\nType LIVE to confirm:");
  if (typed !== "LIVE") return;
  await api("/api/bucket/start", { mode: "live", confirm: "LIVE" });
});

async function refresh() {
  try {
    bucket = await api("/api/bucket");
    if (Date.now() > noteUntil) { note = ""; $("bucket-msg").textContent = bucket.error ? "engine: " + bucket.error : ""; }
    const gf = isGengfu(bucket);
    $("foot-ladder").hidden = gf; $("foot-gengfu").hidden = !gf;
    renderStrip(bucket); renderSignal(bucket); renderPositions(bucket); renderStats(bucket); renderTrades(bucket); renderLive(bucket);
  } catch (e) { if (String(e.message) !== "401") $("bucket-msg").textContent = "Engine server unreachable: " + e.message; }
}

$("toggle").onclick = async () => {
  if (!bucket || busy) return;
  const act = $("toggle").dataset.act, gf = isGengfu(bucket);
  if (act === "start" && bucket.mode === "live") { setNote("This is a live bucket — use “Start live engine” in the Live trading card.", 60); return; }   // 真钱只走 Live 卡片那一条路 (要输入 LIVE)
  if (act === "start" && !confirm("Start the engine for your bucket?\n\nPaper — simulated fills at live market prices, no real money.\n" + (gf ? "Gengfu — BTC, hourly timing model, 1× notional (long / short / flat)" : "Policy Lab ladder · BTC · ETH"))) return;
  if (act === "pause" && !confirm(gf
    ? "Pause = no new positions and no flips. An open position is closed only when the model's exit signal fires."
    : "Pause = no new entries and no adds. Open positions keep their stop-loss and time exit.")) return;
  busy = true; $("toggle").disabled = true; setNote(act + "…", 60);
  try { await api("/api/bucket/" + act, act === "start" ? { mode: "paper" } : {}); await refresh(); setNote(""); }
  catch (e) { setNote(friendly(e), 40); }
  finally { busy = false; $("toggle").disabled = false; }
};
$("stop").onclick = async () => {
  if (!bucket || busy) return;
  const live = bucket.mode === "live";
  if (live) { if (prompt("STOP THE LIVE ENGINE\n\nAny open position is closed at market first (a real order on your Hyperliquid account), then the engine stops and this bucket is archived.\n\nType STOP to confirm:") !== "STOP") return; }
  else if (!confirm("Stop this paper bucket? Any open position is closed at market, the engine stops and the bucket is archived.")) return;
  busy = true; $("stop").disabled = true; setNote("Stopping…", 60);
  try {
    const r = await api("/api/bucket/stop", {}); await refresh();
    const c = r.closed;
    setNote("Bucket stopped." + (c ? " Position closed at market (" + (Number(c.side) > 0 || c.side === "long" ? "long" : "short") + " " + fmtN(Number(c.size), 4) + " BTC" + (c.pnl != null ? ", realised " + sgn(c.pnl) : "") + ")." : " No open position.") + (r.warning ? " " + r.warning : ""), 60);
  } catch (e) { setNote(friendly(e), 60); }
  finally { busy = false; $("stop").disabled = false; }
};

function startPolling() { if (pollTimer) return; refresh(); pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS); }
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
document.addEventListener("visibilitychange", () => document.hidden ? stopPolling() : startPolling());
startPolling();
})();

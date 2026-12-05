// chrome.js — 登录后页面共用的顶部行情栏 + 底部信息栏 (主页不带, 避免每次访问都轮询 /market)
(function () {
  const API = window.NH_API || "https://api.newhorizon.hk";
  const st = document.createElement("style");
  st.textContent = `
.market-bar{position:fixed;top:0;left:0;width:100%;background:rgba(10,15,30,.92);border-bottom:1px solid rgba(255,255,255,.12);color:#fff;z-index:999;display:flex;align-items:center;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;gap:18px;padding:10px 24px;font-size:13px;box-shadow:0 6px 20px rgba(0,0,0,.35)}
.market-bar::-webkit-scrollbar{display:none}.market-item{font-weight:600;white-space:nowrap}
body{padding-top:56px !important}
.nh-footer{margin:40px auto 0;padding-top:22px;border-top:1px solid rgba(255,255,255,.1);width:min(92vw,900px);display:flex;flex-direction:column;align-items:center;gap:12px;font-size:13px;color:rgba(255,255,255,.5);text-align:center}
.nh-footer b{color:rgba(255,255,255,.8)}.nh-footer a{color:#6496ff;text-decoration:none}`;
  document.head.appendChild(st);
  const bar = document.createElement("div"); bar.className = "market-bar"; bar.id = "market-bar";
  bar.innerHTML = ['btc:BTC', 'eth:ETH', 'tsla:TSLA', 'nvda:NVDA', 'xaut:XAUT'].map(x => { const [k, n] = x.split(':'); return `<div class="market-item">${n}: <span id="price-${k}">--</span></div>`; }).join("") + '<div class="market-item" id="market-status">…</div>';
  document.body.prepend(bar);
  const footer = document.createElement("div"); footer.className = "nh-footer";
  footer.innerHTML = `Powered by <b>sanrenxing</b><div>about newhorizon: only you are in the wilderness, you truly understand your place in this world</div><div><a href="mailto:newhorizongroup123@gmail.com">newhorizongroup123@gmail.com</a> · <a href="https://discord.com/channels/1480235046567936252/1485041630645059594" target="_blank" rel="noopener">Discord</a></div>`;
  document.body.appendChild(footer);
  const setV = (id, v) => { const el = document.getElementById(id); if (el) { const n = Number(v); el.textContent = Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v; } };
  let timer = null;
  async function refresh() {
    try {
      const r = await fetch(`${API}/market`); if (!r.ok) throw new Error(r.status);
      const m = await r.json(); setV("price-btc", m.btc); setV("price-eth", m.eth); setV("price-tsla", m.tsla); setV("price-nvda", m.nvda); setV("price-xaut", m.xaut);
      const s = document.getElementById("market-status"); if (s) { s.textContent = "updated " + new Date().toLocaleTimeString(); s.style.color = "#8ede9c"; }
    } catch (e) { const s = document.getElementById("market-status"); if (s) { s.textContent = "market data unavailable"; s.style.color = "rgba(255,255,255,.5)"; } }
  }
  const start = () => { if (timer) return; refresh(); timer = setInterval(refresh, 60000); };   // 60s, 省配额
  const stop = () => { clearInterval(timer); timer = null; };
  document.addEventListener("visibilitychange", () => document.hidden ? stop() : start());
  start();
})();

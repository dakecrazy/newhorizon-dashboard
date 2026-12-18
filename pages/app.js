// Update to your deployed Worker URL, e.g. https://equity-worker.<account>.workers.dev
const API = window.NH_API || "https://api.newhorizon.hk";
//const API = "http://localhost:57745";
// wcsub.js 万一没加载出来 (网络) 也不能让登录坏掉: 这里放一份最小兜底
if (typeof WCSUB === "undefined") {
  window.WCSUB = {
    async ensureSubscribed(p) { try { const t = p.session && p.session.topic, sub = p.client.core.relayer.subscriber; if (t && !(sub.topics || []).includes(t)) await p.client.core.relayer.subscribe(t); return true; } catch (e) { return false; } },
    ready(p) { return this.ensureSubscribed(p); },
    requestWithRetry(send, args, o) { const call = typeof send === "function" ? send : () => send.request(args); return this.withTimeout(call(), (o && o.timeoutMs) || 120000, "wallet-timeout"); },
    withTimeout: (pr, ms, label) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]),
  };
}

const MARKET_INTERVAL_MS = 12_000;

let marketTimer;

function saveAuthSession(token, address) {
  try {
    localStorage.setItem("dashboardToken", token);
    localStorage.setItem("dashboardAddress", address);
  } catch (error) {
    console.warn("localStorage unavailable", error);
  }

  sessionStorage.setItem("dashboardToken", token);
  sessionStorage.setItem("dashboardAddress", address);
}

// 设备检测函数
function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent);
}

function isAndroid() {
  return /Android/.test(navigator.userAgent);
}

function isDesktop() {
  return !isIOS() && !isAndroid() && !/Mobile/.test(navigator.userAgent);
}
// 安卓 Chrome "桌面版网站" 会把 UA 换成桌面; 触屏仍可识别 (2026-12-05)
function isMobileLike() {
  return isIOS() || isAndroid() || /Mobile/.test(navigator.userAgent) || (navigator.maxTouchPoints || 0) > 1;
}
// ---- 平板 (iPad 等): 触屏但不是手机 → 两个入口都给 (主按钮出二维码 + 下方链接打开 App)。与 index.html 头部内联的 mobile 判定保持一致 ----
function isIOSLike() {   // iPadOS 13+ Safari 默认发桌面 UA (Macintosh, 没有 iPad 字样), 只能靠 "Macintosh + 多点触控" 认出 iPad
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && (navigator.maxTouchPoints || 0) > 1);
}
function isPhoneLike() {
  const ua = navigator.userAgent, touch = (navigator.maxTouchPoints || 0) > 1;
  return !/iPad/.test(ua) && (/Android|iPhone|iPod|Mobile/.test(ua) || (touch && Math.min(screen.width, screen.height) < 600));
}
function isTabletLike() { return !isPhoneLike() && (navigator.maxTouchPoints || 0) > 1; }
function isHandheld() { return isIOSLike() || isAndroid(); }   // 真正的手机/平板 (排除触屏笔记本 — 它们没有可拉起的 App)
// 等 MetaMask 内置浏览器注入 provider (注入可能晚于 load), 最多 4s
function waitForProvider(ms = 4000) {
  if (getInjectedProvider()) return Promise.resolve(getInjectedProvider());
  return new Promise((resolve) => {
    const t0 = Date.now();
    const onInit = () => { if (getInjectedProvider()) { cleanup(); resolve(getInjectedProvider()); } };
    const cleanup = () => { clearInterval(iv); window.removeEventListener("ethereum#initialized", onInit); };
    const iv = setInterval(() => { if (getInjectedProvider() || Date.now() - t0 > ms) { cleanup(); resolve(getInjectedProvider()); } }, 200);
    window.addEventListener("ethereum#initialized", onInit);
  });
}
// 用真实 <a> 点击做跳转 (安卓 Chrome/Edge/Samsung 对 location.href 的手势判定不稳定)
function navigateViaAnchor(href) {
  const a = document.createElement("a");
  a.href = href; a.rel = "noopener"; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
}

function getInjectedProvider() {
  if (!window.ethereum) return null;

  if (Array.isArray(window.ethereum.providers)) {
    return (
      window.ethereum.providers.find((provider) => provider.isMetaMask && typeof provider.request === "function") ||
      window.ethereum.providers.find((provider) => typeof provider.request === "function") ||
      null
    );
  }

  return typeof window.ethereum.request === "function" ? window.ethereum : null;
}

function getWalletErrorMessage(error) {
  if (error?.code === 4001) {
    return "你取消了钱包授权或签名。";
  }

  if (error?.message) {
    if (error.message.includes("No matching key")) {
      return "当前钱包没有可用账户，请先在 MetaMask 中解锁并选择账户。";
    }
    if (error.message.includes("User rejected")) {
      return "你取消了钱包授权或签名。";
    }
    return `钱包连接失败: ${error.message}`;
  }

  return "钱包连接失败，请确认 MetaMask 已解锁并已授权当前网站。";
}

// 登录页脚本，仅做 auth 并跳转到 dashboard
// 手机: 无注入钱包 → metamask.app.link/dapp/<本站?autologin=1> 在 MetaMask 内置浏览器打开本站,
// 页面检测到 autologin=1 后自动续上 登录流程 (requestAccounts → challenge → personal_sign → verify)。
const AUTOLOGIN_PARAM = "autologin";

function setLoginStatus(text) {
  const el = document.getElementById("login-status");
  if (el) el.textContent = text || "";
}

function metaMaskAppLink() {
  const url = location.origin + location.pathname + "?" + AUTOLOGIN_PARAM + "=1";
  return "https://metamask.app.link/dapp/" + encodeURIComponent(url);
}
// ---- WalletConnect v2 (Reown): 手机无注入钱包时, 拉起 MetaMask App 授权/签名后跳回本页 ----
const WC_PROJECT_ID = "5f82a195ab3705e2d48293bf139ace76";
// 键名不能含 "wc_" / "wc@" / "walletconnect": WalletConnect SDK 初始化时的旧版迁移 (wc.js 里 wc_storage_version 那段) 会把 localStorage 里
// 名字像它的键当成旧版数据搬进 IndexedDB 并从 localStorage 删掉 — 实测 nh_wc_flow 在新标签页 init 后 0.1s 就被删了
const WC_FLOW_KEY = "nh_login_flow";
const WC_FLOW_TTL_MS = 10 * 60_000;                // 阶段标记 10 分钟内有效 (配对 5 分钟就过期)
// 流程阶段: iOS 记在 localStorage (带时间戳) — 批准连接后 MetaMask 会把本页重开在**新标签页**, sessionStorage 不跨标签页 → 原来记在 sessionStorage 的阶段会丢,
// 跳回后页面只会显示一个干净的 Connect MetaMask。安卓照旧只记 sessionStorage (同标签页; 不想让别的标签页一打开就自动拉起 App)
function setFlow(stage) { const v = stage + "@" + Date.now(); try { if (isIOSLike()) localStorage.setItem(WC_FLOW_KEY, v); else localStorage.removeItem(WC_FLOW_KEY); } catch (e) {} sessionStorage.setItem(WC_FLOW_KEY, v); }
function getFlow() {
  let v = null; try { v = localStorage.getItem(WC_FLOW_KEY); } catch (e) {}
  if (!v) v = sessionStorage.getItem(WC_FLOW_KEY);
  const [stage, t] = String(v || "").split("@");
  if (!stage || Date.now() - Number(t || 0) > WC_FLOW_TTL_MS) { clearFlow(); return null; }
  return stage;
}
function clearFlow() { try { localStorage.removeItem(WC_FLOW_KEY); } catch (e) {} sessionStorage.removeItem(WC_FLOW_KEY); }
let wcMode = "qr";                                  // display_uri 的去向由用户点的入口决定: qr = 画二维码 (电脑 / 平板主按钮) · app = 拉起 App (手机主按钮 / 平板下方链接)
// 钱包连接所在的链 = Hyperliquid 主网签名所在的链 (Arbitrum One)。之前写的是 eip155:1 (站点最早按以太坊主网写的), 与 Hyperliquid 无关,
// 且会让 MetaMask 手机端拒绝授权签名: 它按「签名内容里的链」核对账户权限, 连接时没授权那条链就直接 -32602 且不弹窗。
const WC_CHAIN = 42161;                            // eip155:42161 Arbitrum One (官方 JS SDK 主网 approveAgent 的签名链; 测试网是 421614, 会员页会按签名内容自动补连)
const WC_NAMESPACES = { eip155: { methods: ["eth_sendTransaction", "eth_signTransaction", "eth_sign", "personal_sign", "eth_signTypedData", "eth_signTypedData_v4", "wallet_switchEthereumChain", "net_version"], chains: ["eip155:" + WC_CHAIN], events: ["chainChanged", "accountsChanged"], accounts: [] } };
let wcProvider = null;
function openMetaMaskApp() {   // 已有会话/待处理请求: 只需把 App 带到前台
  const universal = "https://metamask.app.link/";
  navigateViaAnchor(isAndroid() ? "intent://#Intent;package=io.metamask;scheme=metamask;S.browser_fallback_url=" + encodeURIComponent(universal) + ";end" : universal);
}
// iOS 的 universal link (https://metamask.app.link/…) 只有在**用户手势内**的导航才会交给 App; setTimeout / 异步回调里的程序化 <a>.click()
// 会被 Safari 当成普通网页导航 (metamask.app.link 对浏览器回 307 → metamask.com/download), MetaMask 根本收不到 wc: URI。
// 所以 iOS 上所有深链都改成: 把 #login 按钮换成 "Open MetaMask →", 由用户点一下 (手势内) 再跳; 安卓 intent:// 不受此限, 照旧自动拉起。
function wcDeepLink(uri) {
  const enc = encodeURIComponent(uri), universal = "https://metamask.app.link/wc?uri=" + enc;
  return isAndroid() ? "intent://wc?uri=" + enc + "#Intent;package=io.metamask;scheme=metamask;S.browser_fallback_url=" + encodeURIComponent(universal) + ";end" : universal;
}
function armOpenApp(label, note, action) {   // 把 #login 变成"点一下才跳转"的按钮; action 在 onclick 里同步执行 (= 手势内)
  const b = document.getElementById("login"); if (!b) return;
  b.textContent = label;
  b.onclick = () => { try { action(); } catch (e) { console.error(e); setLoginStatus(getWalletErrorMessage(e)); } };
  if (note) setLoginStatus(note);
}
function openMetaMaskWC(uri) {   // 新配对: 带 wc: URI 拉起 (安卓: 手势外也有效; iOS 只能在用户手势内调用 → 见 armOpenApp)
  navigateViaAnchor(wcDeepLink(uri));
  setLoginStatus("Opening MetaMask… approve the connection, then sign. You will return here.");
}
async function getWalletConnectProvider() {
  if (wcProvider) return wcProvider;
  const { default: UniversalProvider } = await import("./wc.js");
  const p = await UniversalProvider.init({ projectId: WC_PROJECT_ID, chains: [WC_CHAIN], metadata: { name: "newhorizon", description: "newhorizon membership", url: "https://newhorizon.hk", icons: [] } });
  p.on("display_uri", (uri) => {   // 手机 (app 模式): 深链; 平板/电脑 (qr 模式): 二维码
    if (wcMode === "app") { if (isIOSLike()) armOpenApp("Open MetaMask →", "Ready. Tap to open MetaMask and approve the connection. You will return here.", () => navigateViaAnchor(wcDeepLink(uri))); else openMetaMaskWC(uri); }
    else showQr(uri);
  });
  const orig = p.request.bind(p);
  p.request = async (args) => {   // 手机: 签名请求发出后把 MetaMask 带到前台 (安卓: 900ms 后自动拉起; iOS: 按钮变 Open MetaMask to sign, 等用户点)
    const res = orig(args);
    if (args && args.method === "personal_sign" && isMobileLike()) {
      if (isIOSLike()) armOpenApp("Open MetaMask to sign →", "Signature request sent. Tap to open MetaMask and approve it.", openMetaMaskApp);
      else setTimeout(openMetaMaskApp, 900);
    }
    return res;
  };
  wcProvider = p; return p;
}
// 深链触发后留一个手势兜底按钮 (无手势的 intent/universal link 可能被浏览器拦截); 失败后按钮仍是同一个重试, 不会变成死按钮
function armRetry(label, fn) {
  const b = document.getElementById("login"); if (!b) return;
  b.textContent = label; b.onclick = () => Promise.resolve().then(fn).catch((e) => { console.error(e); setLoginStatus(getWalletErrorMessage(e)); });
}
const SIGN_TIMEOUT_MS = 150000;                    // 签名请求 2.5 分钟没应答 → 明确提示 (而不是永远 Waiting for MetaMask…)
const PAIR_TIMEOUT_MS = 300000;                    // 二维码 5 分钟没人扫 → 提示重试
function loginFailed(msg) {                        // 不用 alert(): 弹窗会卡住页面 (状态行停在旧文案, 用户只看到 "Waiting for MetaMask…")
  console.warn("login:", msg); setLoginStatus(msg);
  const b = document.getElementById("login"); if (b && /…$/.test(b.textContent)) b.textContent = "Connect MetaMask";
}
async function finishWCSignIn() {
  const p = await getWalletConnectProvider();
  // SDK 只在发起配对时订阅会话话题; 从 MetaMask 跳回后页面重载, 恢复出来的会话没有订阅 → 签名应答回不来 → 先补订
  // (不再做只读往返探测当闸门: 钱包对探测方法是否应答没有保证, 探测失败会把真正的签名请求挡住; 应答丢失交给 requestWithRetry 重发)
  if (!(await WCSUB.ensureSubscribed(p))) throw new Error("wallet-not-ready");
  await login(p); clearFlow();
}
// 旧会话不可信: 钱包端可能早已删除, 而 SDK 的 eth_requestAccounts 只读本地缓存 (不问钱包), "探测存活"永远通过。
// 登录一律重新配对。**必须在同一个 provider 实例上断开旧会话, 不要再 init 出第二个实例**:
// 两个实例共用同一份存储会互相干扰 — 实测二次扫码登录时, 钱包对每个请求都应答了, 新实例一个都收不到 → 永远 Waiting for MetaMask。
async function freshWCProvider(p) {
  if (!p) return getWalletConnectProvider();
  try {
    const sessions = (p.client && p.client.session && p.client.session.getAll) ? p.client.session.getAll() : [];
    for (const s of sessions) {
      try { await WCSUB.withTimeout(Promise.resolve(p.disconnect({ topic: s.topic })), 4000, "disconnect-timeout"); }
      catch (e) { console.warn("WC disconnect", s.topic && s.topic.slice(0, 8), e); }
    }
  } catch (e) { console.warn("WC fresh", e); }
  return p;
}
async function loginWithWalletConnect() {
  const p = await freshWCProvider(await getWalletConnectProvider());
  wcMode = "app";
  if (!p.session) {
    setFlow("connect");
    armRetry("MetaMask didn't open? Tap again", loginWithWalletConnect);
    await p.connect({ namespaces: WC_NAMESPACES });     // → display_uri → 安卓: 深链拉起 · iOS: 按钮变 Open MetaMask → 等用户点 · 钱包批准 (SDK 要求 init() 后才能读 session / connect)
    if (wcMode !== "app") return;                       // 用户中途改走了二维码入口 (startQrLogin), 这条流程让位
  }
  setFlow("sign");
  armRetry("Finish sign-in (opens MetaMask)", finishWCSignIn);
  // iOS: 批准连接后 MetaMask 会把本页重开在**新标签页**; 原页面若继续自动发签名, 就成了没人看的"幽灵流程" (后台再弹一次签名)。
  // 且 iOS 拉起 App 必须靠手势 → 这里不自动发签名, 留给用户正在看的那个标签页 (DOMContentLoaded → resumeWalletConnectFlow → Finish sign-in)
  if (isIOSLike()) { setLoginStatus("Wallet connected. Tap to finish signing in."); return; }
  setLoginStatus("Wallet connected. Approve the login signature in MetaMask…");
  await finishWCSignIn();
}
// ---- 电脑: 同一个 wc: URI 画成二维码, 手机 MetaMask 扫码批准 + 签名; 页面不跳转, 没有"跳回"问题 ----
async function showQr(uri) {
  // 先等网页连上钱包中继再出二维码: 否则用户扫得太快时, 钱包发来的连接请求在网页订阅之前到达而丢失 (表现为一直 "Scan the QR code…")
  const p = wcProvider;
  for (let i = 0; i < 80 && p && p.client && p.client.core && !p.client.core.relayer.connected; i++) { if (i === 0) setLoginStatus("Connecting to wallet relay…"); await new Promise((r) => setTimeout(r, 100)); }
  setLoginStatus("Scan the QR code with MetaMask on your phone…");
  let ov = document.getElementById("wc-qr");
  if (!ov) {
    ov = document.createElement("div"); ov.id = "wc-qr";
    ov.innerHTML = '<div class="wc-card"><div class="wc-t">Scan with MetaMask</div><img id="wc-qr-img" alt="WalletConnect QR code"><div class="wc-s">Open MetaMask on your phone → menu → Scan QR code, then approve the connection and sign the login message on the phone.</div><button id="wc-qr-x" type="button">Close</button></div>';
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
async function loginWithWalletConnectQR() {
  wcMode = "qr";
  const p = await freshWCProvider(await getWalletConnectProvider());   // 旧会话一律丢弃 (disconnect) → 下面必然重新配对出二维码
  setLoginStatus("Scan the QR code with MetaMask on your phone…");
  try { await WCSUB.withTimeout(p.connect({ namespaces: WC_NAMESPACES }), PAIR_TIMEOUT_MS, "pair-timeout"); }   // 即使残留旧会话也重新配对: 旧会话可能早已没人应答
  finally { hideQr(); }
  setLoginStatus("Wallet connected. Approve the login signature on your phone…");
  await finishWCSignIn();
}
// 从 MetaMask 跳回后页面被重载 (安卓: 同标签页 · iOS: 新标签页, 阶段从 localStorage 恢复): 有会话则等用户点一下完成签名 (需要手势才能再次拉起 App); 无会话则重新连接
async function resumeWalletConnectFlow() {
  try {
    const stage = getFlow(); if (!stage) return;
    const p = await getWalletConnectProvider(); wcMode = "app";
    if (p.session) { setLoginStatus("Wallet connected. Tap to finish signing in."); armRetry("Finish sign-in (opens MetaMask)", finishWCSignIn); }
    else if (isIOSLike()) { clearFlow(); setLoginStatus("Connection not completed. Tap the button to try again."); }   // iOS 新标签页一打开就自动建配对, 没有手势也拉不起 App → 只提示
    else await loginWithWalletConnect();
  } catch (e) { console.error("WC resume", e); setLoginStatus(getWalletErrorMessage(e)); }
}

// 安卓: intent:// 指定包名, 不依赖 App Link 校验; 未安装则回退到 app.link 网页
function metaMaskIntentLink() {
  const enc = encodeURIComponent(location.origin + location.pathname + "?" + AUTOLOGIN_PARAM + "=1");
  return "intent://metamask.app.link/dapp/" + enc + "#Intent;scheme=https;package=io.metamask;S.browser_fallback_url=" + encodeURIComponent("https://metamask.app.link/dapp/" + enc) + ";end";
}

async function login(ethereumProvider) {
  ethereumProvider = ethereumProvider || getInjectedProvider();
  if (!ethereumProvider || typeof ethereumProvider.request !== "function") {
    loginFailed("No wallet detected. Install the MetaMask extension from metamask.io, or open this site on your phone.");
    return;
  }
  try {
    setLoginStatus("Waiting for MetaMask…");
    if (!ethereumProvider || typeof ethereumProvider.request !== "function") {
      loginFailed("No wallet detected. Install the MetaMask extension from metamask.io, or open this site on your phone.");
      return;
    }

    const [address] = await ethereumProvider.request({
      method: "eth_requestAccounts"
    });
    if (!address) throw new Error("No account returned from wallet");

    const challengeRes = await fetch(`${API}/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address })
    });
    if (!challengeRes.ok) throw new Error(`challenge HTTP ${challengeRes.status}`);

    const challenge = await challengeRes.json();
    if (!challenge.ok) return loginFailed("Login challenge was denied — tap the button to try again.");

    const message = challenge.message;
    // 签名前补订会话话题 (WalletConnect 恢复出来的会话默认没订阅 → 钱包签了, 应答也回不来); 应答丢失由 requestWithRetry 重发兜底
    if (ethereumProvider !== getInjectedProvider() && typeof WCSUB !== "undefined") {
      if (!(await WCSUB.ensureSubscribed(ethereumProvider))) throw new Error("wallet-not-ready");
    }
    const SIGN_ARGS = { method: "personal_sign", params: [message, address] };
    const signature = (ethereumProvider === getInjectedProvider())
      ? await WCSUB.withTimeout(ethereumProvider.request(SIGN_ARGS), SIGN_TIMEOUT_MS, "sign-timeout")     // 插件: 不重发 (会弹多个窗口)
      : await WCSUB.requestWithRetry(ethereumProvider, SIGN_ARGS, { timeoutMs: SIGN_TIMEOUT_MS });        // WalletConnect: 应答丢了就自动重发

    const res = await fetch(`${API}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address, signature, message })
    });
    if (!res.ok) {
      let why = ""; try { why = (await res.json()).error || ""; } catch (e) {}
      throw new Error(`verify HTTP ${res.status}${why ? " (" + why + ")" : ""}`);
    }

    const data = await res.json();
    if (!data.ok) return loginFailed("Signature was not accepted — tap the button to try again.");

    saveAuthSession(data.token, address);
    // 记下登录用的通道: 会员页授权 API 钱包时必须走同一条 (两条通道背后可能是不同的钱包 / 账户 — 例: 电脑装了插件, 但用户是手机扫码登录的)
    try { localStorage.setItem("loginChannel", ethereumProvider === getInjectedProvider() ? "injected" : "wc"); } catch (e) {}
    // 分流 (按角色): owner / 会员 (NEU 月费有效) → 个人交易页; 非会员 → 广告页 (含开通入口)
    const role = data.role || (data.member ? "member" : "guest");
    localStorage.setItem("dashboardRole", role);
    window.location.href = role === "owner" || data.member ? "member.html" : "dashboard.html";
  } catch (error) {
    console.error(error);
    const m = String(error && error.message || error);
    if (m === "sign-timeout") return loginFailed("No response from the wallet after 2.5 minutes. Open MetaMask (on the phone you scanned with) and approve the signature, then tap the button to try again.");
    if (m === "pair-timeout") return loginFailed("The QR code was not scanned in time — tap the button to try again.");
    if (m === "relay-not-ready" || m === "wallet-not-ready") return loginFailed("The wallet channel is not ready yet (wallet relay slow or the phone's wallet is not responding). Open MetaMask on the phone you signed in with, check the network / proxy, then tap the button to try again.");
    loginFailed(getWalletErrorMessage(error) + " — tap the button to try again.");
  }
}

// 中继不可用时的兜底: 在 MetaMask 内置浏览器打开本站续登 (app.link + autologin=1)。iOS 上它同样是 universal link → 同样只能由用户点
function openInAppBrowser() {
  const link = isAndroid() ? metaMaskIntentLink() : metaMaskAppLink();
  const note = "Opens this site inside MetaMask's browser. Approve the signature there. You will land on your dashboard inside MetaMask.";
  if (isIOSLike()) return armOpenApp("Open in MetaMask →", note, () => navigateViaAnchor(link));
  setLoginStatus(note); navigateViaAnchor(link);
  setTimeout(() => armOpenApp("MetaMask didn't open? Tap again", null, () => navigateViaAnchor(link)), 2500);
}
function resetLoginButton() {
  const b = document.getElementById("login"); if (!b) return;
  b.textContent = "Connect MetaMask"; b.onclick = onLoginClick;
}
function onLoginClick() {
  if (getInjectedProvider()) return login();
  if (isPhoneLike()) {
    // 手机: WalletConnect v2 拉起 MetaMask App 授权/签名后跳回本页; 中继不可用则回退到 app.link (内置浏览器续登)
    return loginWithWalletConnect().catch((e) => { console.error("WalletConnect failed, fallback to app.link", e); clearFlow(); openInAppBrowser(); });
  }
  // 电脑无插件 / 平板 (iPad 等): 同一个按钮直接出二维码 — 手机 MetaMask 扫码; 页面不跳转, 不依赖 iOS 的深链手势
  return startQrLogin();
}
document.getElementById("login").onclick = onLoginClick;
async function startQrLogin() {
  if (isTabletLike()) resetLoginButton();   // 之前若点过"Open MetaMask app instead" (按钮被换成 Open MetaMask →), 出二维码时换回默认
  setLoginStatus("Scan the QR code with MetaMask on your phone…");
  try { await loginWithWalletConnectQR(); }
  catch (e) {
    hideQr(); console.error("WC QR", e);
    const m = String(e && e.message || e);
    if (m === "pair-timeout") return loginFailed("The QR code was not scanned in time — tap the button to try again.");
    if (m === "relay-not-ready" || m === "wallet-not-ready") return loginFailed("The wallet channel is not ready yet (wallet relay slow or the phone's wallet is not responding). Open MetaMask on the phone you signed in with, check the network / proxy, then tap the button to try again.");
    setLoginStatus(getWalletErrorMessage(e) + " — or install the MetaMask extension from metamask.io.");
  }
}
// 状态行下面的小链接: 电脑有插件 → 用手机钱包扫码; 平板 (iPad 自己扫不了自己的屏幕, 但 App 就在同一台机器上) → 打开 MetaMask App
const altLink = document.getElementById("login-alt");
if (altLink) {
  const tabletApp = isTabletLike() && isHandheld();
  if (tabletApp) altLink.textContent = "Open MetaMask app instead";
  else if (isTabletLike()) altLink.style.display = "none";   // 触屏笔记本: 没有可拉起的 App, 只留二维码
  altLink.onclick = (e) => {
    e.preventDefault();
    if (isPhoneLike()) return;                               // 手机: 链接本来就隐藏 (html.mobile), 双保险
    if (tabletApp) return loginWithWalletConnect().catch((err) => { console.error("WalletConnect failed, fallback to app.link", err); clearFlow(); openInAppBrowser(); });
    if (!isMobileLike()) startQrLogin();
  };
}

window.addEventListener("DOMContentLoaded", () => {   // 不用 load: 国内网络下外部资源会拖住 load
  // 从 MetaMask 跳回后若页面被重载: 自动续上 WalletConnect 流程
  if (isMobileLike() && !getInjectedProvider() && getFlow()) resumeWalletConnectFlow();
  // 预取 wc.js (493 KB): 真点按钮时就只剩中继握手, 二维码 / "Open MetaMask →" 出得更快。只下载不 init — 不为每个访客占一条中继连接
  if ((isPhoneLike() || isTabletLike()) && !getInjectedProvider()) setTimeout(() => { import("./wc.js").catch(() => {}); }, 1500);
  const auto = new URLSearchParams(location.search).get(AUTOLOGIN_PARAM) === "1";
  if (auto) {
    history.replaceState(null, "", location.pathname);
    setLoginStatus("Signing in with MetaMask…");
    waitForProvider().then((p) => {
      if (!p) { setLoginStatus("Wallet not detected. Tap Connect MetaMask to sign in."); return; }
      login();
    });
  }
});
// iOS Safari 没有跳回导航时, 页面是从 bfcache 恢复的 (pageshow.persisted): 重新按会话状态摆好按钮
window.addEventListener("pageshow", (ev) => { if (ev.persisted && isMobileLike() && !getInjectedProvider() && getFlow()) resumeWalletConnectFlow(); });

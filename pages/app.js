// Update to your deployed Worker URL, e.g. https://equity-worker.<account>.workers.dev
const API = "https://api.newhorizon.hk";
//const API = "http://localhost:57745";

const MARKET_INTERVAL_MS = 12_000;
const MARKET_API = `${API}/market`;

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

function setMarketValue(id, price) {
  const element = document.getElementById(id);
  if (!element) return;

  const num = Number(price);
  element.innerText = Number.isFinite(num) ? num.toFixed(2) : price;
}

async function refreshMarketPrices() {
  try {
    const status = document.getElementById("market-status");
    const res = await fetch(MARKET_API);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const market = await res.json();

    setMarketValue("price-btc", market.btc);
    setMarketValue("price-eth", market.eth);
    setMarketValue("price-tsla", market.tsla);
    setMarketValue("price-nvda", market.nvda);
    setMarketValue("price-xaut", market.xaut);

    if (status) {
      status.innerText = `更新于 ${new Date().toLocaleTimeString()}`;
      status.style.color = "#8ede9c";
    }
  } catch (error) {
    const status = document.getElementById("market-status");
    if (status) {
      status.innerText = "行情获取失败，稍后重试";
      status.style.color = "#f79a9a";
    }
    console.error(error);
  }
}

function startMarketTicker() {
  const marketBar = document.getElementById("market-bar");
  if (marketBar) {
    marketBar.style.display = "flex";
  }

  if (marketTimer) clearInterval(marketTimer);
  refreshMarketPrices();
  marketTimer = setInterval(refreshMarketPrices, MARKET_INTERVAL_MS);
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

async function login() {
  const ethereumProvider = getInjectedProvider();
  if (!ethereumProvider || typeof ethereumProvider.request !== "function") {
    alert("未检测到可用的钱包插件，请确认 MetaMask 已安装并启用。");
    return;
  }
  try {
    setLoginStatus("Waiting for MetaMask…");
    if (!ethereumProvider || typeof ethereumProvider.request !== "function") {
      alert("未检测到可用的钱包插件，请确认 MetaMask 已安装并启用。");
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
    if (!challenge.ok) return alert("Denied");

    const message = challenge.message;
    const signature = await ethereumProvider.request({
      method: "personal_sign",
      params: [message, address]
    });

    const res = await fetch(`${API}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address, signature, message })
    });
    if (!res.ok) throw new Error(`verify HTTP ${res.status}`);

    const data = await res.json();
    if (!data.ok) return alert("Denied");

    saveAuthSession(data.token, address);
    window.location.href = "dashboard.html";
  } catch (error) {
    console.error(error);
    setLoginStatus("");
    alert(getWalletErrorMessage(error));
  }
}

document.getElementById("login").onclick = async () => {
  if (getInjectedProvider()) return login();
  if (isIOS() || isAndroid()) {
    // 裸 metamask:// 只是打开 App, 没有签名请求也回不来 (2026-12-05 修); 改走 app.link 在内置浏览器里续登。
    const link = metaMaskAppLink();
    setLoginStatus("Opening MetaMask… approve the signature there, you will return here automatically.");
    window.location.href = link;
    setTimeout(() => {
      const b = document.getElementById("login");
      b.textContent = "MetaMask didn't open? Tap again";
      b.onclick = () => window.open(link, "_blank");
    }, 2500);
    return;
  }
  setLoginStatus("MetaMask extension not detected. Install it, or open this site inside the MetaMask app.");
};

window.addEventListener("load", () => {
  if (document.getElementById("market-bar")) {
    startMarketTicker();
  }
  const auto = new URLSearchParams(location.search).get(AUTOLOGIN_PARAM) === "1";
  if (auto && getInjectedProvider()) {
    history.replaceState(null, "", location.pathname);
    setLoginStatus("Signing in with MetaMask…");
    login();
  }
});

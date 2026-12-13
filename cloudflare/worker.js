import { verifyMessage } from "@ethersproject/wallet";
import jwt from "@tsndr/cloudflare-worker-jwt";

// JWT: 首选非对称 ES256 — env.JWT_SECRET = 私钥 JWK 的 JSON 字符串 (签发); 引擎服务器只拿公钥 (cloudflare/jwt_pub.jwk) 验签。
// 兼容旧部署: 若 JWT_SECRET 是普通字符串则退回 HS256。本库算法必须显式传 (默认 HS256, EC JWK 配默认算法会报 Invalid JWK kty)。
function jwtKey(env) {
  try {
    const k = JSON.parse(env.JWT_SECRET);
    if (k && typeof k === "object" && k.kty) {
      // 验签必须用公钥 (私钥 JWK 的 key_ops 是 sign, WebCrypto 不允许拿它做 verify): 去掉 d
      const pub = Object.fromEntries(Object.entries(k).filter(([n]) => n !== "d")); pub.key_ops = ["verify"];
      return { key: k, verifyKey: pub, alg: "ES256" };
    }
  } catch {}
  return { key: env.JWT_SECRET, verifyKey: env.JWT_SECRET, alg: "HS256" };
}
const TOKEN_TTL_S = 24 * 3600;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") return handleOptions(req);

    if (url.pathname === "/challenge") return challenge(req, env);
    if (url.pathname === "/update") return update(req, env);
    if (url.pathname === "/verify") return verify(req, env);
    if (url.pathname === "/membership") return membership(req, env);
    if (url.pathname === "/data") return data(req, env);
    if (url.pathname === "/market") return market();

    return new Response("Not Found", { status: 404 });
  }
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-update-key"
};

function jsonResponse(data, init = {}) {
  const headers = new Headers(init.headers || {});
  Object.entries(CORS_HEADERS).forEach(([key, value]) => headers.set(key, value));
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(data), { ...init, headers });
}

function handleOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

// 请求体校验: 坏 JSON / 缺字段 / 地址格式不对 → 400 (原本会抛异常变 500, 白白消耗 Worker 额度)
const isAddress = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
async function readJson(req) {
  try { return await req.json(); } catch { return null; }
}

async function challenge(req, env) {
  const body = await readJson(req);
  const address = body?.address;
  if (!isAddress(address)) {
    return jsonResponse({ ok: false }, { status: 400 });
  }

  const nonce = crypto.randomUUID();
  const key = `nonce:${address.toLowerCase()}`;

  // 15 分钟: 手机扫码登录时, 用户在手机上批准连接、再找到签名请求, 5 分钟不够 (超时后 verify 回 401, 用户只看到一直 Waiting)
  await env.NEWHORIZON_WORKER.put(key, nonce, { expirationTtl: 900 });

  const message = `Equity Dashboard Login\nNonce: ${nonce}`;
  return jsonResponse({ ok: true, message });
}
async function verify(req, env) {
  const b = await readJson(req);
  const { address, signature, message } = b || {};
  if (!isAddress(address) || typeof signature !== "string" || typeof message !== "string") {
    return jsonResponse({ ok: false }, { status: 400 });
  }

  const nonceKey = `nonce:${address.toLowerCase()}`;
  const nonce = await env.NEWHORIZON_WORKER.get(nonceKey);
  if (!nonce) {
    return jsonResponse({ ok: false, error: "nonce expired or not found" }, { status: 401 });
  }

  const expectedMessage = `Equity Dashboard Login\nNonce: ${nonce}`;
  if (message !== expectedMessage) {
    return jsonResponse({ ok: false, error: "message does not match the challenge" }, { status: 401 });
  }

  let recovered;
  try {
    recovered = verifyMessage(message, signature);
  } catch {
    return jsonResponse({ ok: false, error: "malformed signature" }, { status: 401 });
  }

  if (recovered.toLowerCase() !== address.toLowerCase()) {
    return jsonResponse({ ok: false, error: "signature from a different account" }, { status: 401 });
  }

  // 2026-12: 登录对所有人开放。可选：设置 ALLOWED_ADDRESSES (逗号分隔) 则恢复白名单；未设置 = 放行。
  if (env.ALLOWED_ADDRESSES && env.ALLOWED_ADDRESSES.trim()) {
    const whitelist = env.ALLOWED_ADDRESSES.split(",").map(a => a.trim().toLowerCase()).filter(Boolean);
    if (whitelist.length && !whitelist.includes(address.toLowerCase())) {
      return jsonResponse({ ok: false }, { status: 403 });
    }
  }

  await env.NEWHORIZON_WORKER.delete(nonceKey);

  // 分流角色: owner (站点所有者, 免月费) / member (月费有效) / guest
  const m = await getMembership(env, address);
  const role = roleFor(env, address, m.member);
  const { key, alg } = jwtKey(env);
  const token = await jwt.sign(
    { sub: address, role, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_S },
    key, alg
  );
  return jsonResponse({ ok: true, token, role, member: role === "owner" || m.member, until: m.until });
}

// ---------- Membership: NEU 月费 (10 NEU / 30 天), 转账到国库地址 ----------
const NEU_TOKEN = "0xf0bfdaf831733055E413CD785C723D1bFDA1A6E7";
const FEE_WEI = 10n * 10n ** 18n;
const FEE_DAYS = 30;
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ETH_RPCS = ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://rpc.ankr.com/eth"];

async function ethRpc(method, params) {
  let last;
  for (const url of ETH_RPCS) {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      const j = await r.json();
      if (j.result !== undefined && j.error === undefined) return j.result;
      last = j.error;
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error("rpc failed");
}

// 纯函数: 从回执日志累加 (address → treasury) 的 NEU 转账金额 (wei)
function paidNeuWei(receipt, address, treasury) {
  const a = address.toLowerCase(), t = treasury.toLowerCase(), neu = NEU_TOKEN.toLowerCase();
  let paid = 0n;
  for (const log of receipt?.logs || []) {
    if ((log.address || "").toLowerCase() !== neu) continue;
    if (log.topics?.[0] !== TRANSFER_TOPIC || (log.topics?.length || 0) < 3) continue;
    const from = "0x" + log.topics[1].slice(26), to = "0x" + log.topics[2].slice(26);
    if (from === a && to === t) paid += BigInt(log.data || "0x0");
  }
  return paid;
}

const memberKey = (address) => `member:${address.toLowerCase()}`;
// 角色: OWNER_ADDRESSES (逗号分隔, 不分大小写) 里的地址 = owner, 不需要付月费
function roleFor(env, address, member) {
  const owners = String(env.OWNER_ADDRESSES || "").split(",").map((a) => a.trim().toLowerCase()).filter(Boolean);
  return owners.includes(String(address).toLowerCase()) ? "owner" : member ? "member" : "guest";
}

async function getMembership(env, address) {
  const raw = await env.NEWHORIZON_WORKER.get(memberKey(address));
  let rec = null;
  try { rec = raw ? JSON.parse(raw) : null; } catch { rec = null; }
  const until = rec?.until || 0;
  return { member: Date.now() < until, until, tx: rec?.tx || null };
}

async function authedAddress(req, env) {
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { verifyKey, alg } = jwtKey(env);
  // 格式损坏的 token 会让 jwt.verify 抛异常 (原本 → 500); 一律当作未登录 → 401
  let ok = false;
  try { ok = !!token && !!(await jwt.verify(token, verifyKey, alg)); } catch { ok = false; }
  if (!ok) return null;
  const decoded = jwt.decode(token); // 本库 decode() 返回 { header, payload }
  const sub = decoded?.payload?.sub;
  return sub ? String(sub).toLowerCase() : null;
}

async function membership(req, env) {
  let body = {};
  try { body = await req.json(); } catch {}
  const url = new URL(req.url);
  const sub = await authedAddress(req, env);
  if (!sub) {
    // 服务端复检 (Mac 引擎的「会员到期 → 自动暂停」): 没有 JWT 时只允许按地址做只读查询
    // (GET /membership?address=0x… 或 POST {address})。会员是否有效本就是链上可查的公开事实, 不需要会员在线。
    const address = String(body.address || url.searchParams.get("address") || "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) return jsonResponse({ ok: false, error: "unauthorized" }, { status: 401 });
    const m = await getMembership(env, address);
    const role = roleFor(env, address, m.member);
    return jsonResponse({ ok: true, role, member: role === "owner" || m.member, until: m.until });
  }
  const address = String(body.address || "").toLowerCase();
  if (!address || address !== sub) return jsonResponse({ ok: false, error: "address mismatch" }, { status: 403 });

  const treasury = String(env.TREASURY_ADDRESS || "").toLowerCase();
  const base = { ok: true, feeNeu: Number(FEE_WEI / 10n ** 18n), days: FEE_DAYS, token: NEU_TOKEN, treasury: treasury || null };

  if (!body.txHash) {
    const m = await getMembership(env, address);
    const role = roleFor(env, address, m.member);
    return jsonResponse({ ...base, role, member: role === "owner" || m.member, until: m.until, tx: m.tx });
  }

  const txHash = String(body.txHash).toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) return jsonResponse({ ok: false, error: "bad tx hash" }, { status: 400 });
  if (!treasury) return jsonResponse({ ok: false, error: "treasury not configured" }, { status: 500 });

  const receipt = await ethRpc("eth_getTransactionReceipt", [txHash]);
  if (!receipt) return jsonResponse({ ok: false, pending: true, error: "tx not mined yet" }, { status: 202 });
  if (String(receipt.status) !== "0x1") return jsonResponse({ ok: false, error: "tx reverted" }, { status: 400 });

  const paid = paidNeuWei(receipt, address, treasury);
  if (paid < FEE_WEI) {
    return jsonResponse({ ok: false, error: `insufficient: ${Number(paid / 10n ** 18n)} NEU to treasury, need ${Number(FEE_WEI / 10n ** 18n)}` }, { status: 400 });
  }
  const txKey = `neu:tx:${txHash}`;
  if (await env.NEWHORIZON_WORKER.get(txKey)) return jsonResponse({ ok: false, error: "tx already used" }, { status: 409 });

  const m = await getMembership(env, address);
  const until = Math.max(Date.now(), m.until) + FEE_DAYS * 86400 * 1000;
  await env.NEWHORIZON_WORKER.put(memberKey(address), JSON.stringify({ until, tx: txHash, updated: Date.now() }));
  await env.NEWHORIZON_WORKER.put(txKey, address, { expirationTtl: 400 * 86400 });
  return jsonResponse({ ok: true, member: true, until, tx: txHash, paidNeu: Number(paid / 10n ** 18n) });
}
async function update(req, env) {
  if (req.headers.get("x-update-key") !== env.UPDATE_KEY) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { equity, analysis } = await req.json();

  await env.NEWHORIZON_WORKER.put("current-equity", JSON.stringify(equity));
  await env.NEWHORIZON_WORKER.put("current-analysis", analysis);

  return jsonResponse({ ok: true });
}

async function data(req, env) {
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { verifyKey, alg } = jwtKey(env);
  if (!token || !(await jwt.verify(token, verifyKey, alg))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const equityRaw = await env.NEWHORIZON_WORKER.get("current-equity");
  const analysis = await env.NEWHORIZON_WORKER.get("current-analysis");

  let equity = [];
  if (equityRaw) {
    try {
      equity = JSON.parse(equityRaw);
    } catch {
      return jsonResponse({ ok: false, error: "Invalid equity payload" }, { status: 500 });
    }
  }

  return jsonResponse({
    equity,
    analysis
  });
}

async function market() {
  const url = "https://api.hyperliquid.xyz/info";
  const requests = [
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" })
    }).then((r) => r.json()),
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "spotMetaAndAssetCtxs" })
    }).then((r) => r.json()),
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs", dex: "xyz" })
    }).then((r) => r.json())
  ];

  const [perpResult, spotResult, hip3Result] = await Promise.all(requests);
  const [perpMeta, perpAssetCtxs] = perpResult;
  const [spotMeta, spotAssetCtxs] = spotResult;
  const [hip3Meta, hip3AssetCtxs] = hip3Result;

  const btcIndex = perpMeta.universe.findIndex((u) => u.name === "BTC");
  const ethIndex = perpMeta.universe.findIndex((u) => u.name === "ETH");
  const tslaIndex = hip3Meta.universe.findIndex((u) => u.name === "xyz:TSLA");
  const nvdaIndex = hip3Meta.universe.findIndex((u) => u.name === "xyz:NVDA");
  const xautIndex = 182;

  return jsonResponse({
    btc: perpAssetCtxs[btcIndex]?.markPx ?? null,
    eth: perpAssetCtxs[ethIndex]?.markPx ?? null,
    tsla: hip3AssetCtxs[tslaIndex]?.markPx ?? null,
    nvda: hip3AssetCtxs[nvdaIndex]?.markPx ?? null,
    xaut: spotAssetCtxs[xautIndex]?.markPx ?? null
  });
}

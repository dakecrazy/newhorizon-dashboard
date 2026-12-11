// Self-test for worker.js JWT handling (ES256 private JWK secret + HS256 fallback). Never prints key material.
import fs from "node:fs";
import { Wallet } from "/Users/nhg/.hermes/cache/scratch/nh_dash/node_modules/@ethersproject/wallet/lib/index.js";
const worker = (await import("/Users/nhg/.hermes/cache/scratch/nh_dash/cloudflare/worker.js")).default;

function mockEnv(secret, owners) {
  const kv = new Map();
  return { JWT_SECRET: secret, OWNER_ADDRESSES: owners, TREASURY_ADDRESS: "0x" + "11".repeat(20), UPDATE_KEY: "x",
    NEWHORIZON_WORKER: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } } };
}
const post = (env, path, body, headers = {}) => worker.fetch(new Request("https://api.test" + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), env);
const b64 = (s) => JSON.parse(Buffer.from(s, "base64url").toString());
let fails = 0; const check = (name, ok, info = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (info ? "  " + info : "")); if (!ok) fails++; };

const priv = JSON.parse(fs.readFileSync(process.env.HOME + "/.newhorizon/jwt_es256_private.jwk", "utf8"));
const w = new Wallet("0x" + "5a".repeat(32)), addr = w.address;
async function login(env, address) {
  const ch = await (await post(env, "/challenge", { address })).json();
  const sig = await w.signMessage(ch.message);
  const r = await post(env, "/verify", { address, signature: sig, message: ch.message });
  return { status: r.status, body: await r.json() };
}
// 1) ES256, owner
let env = mockEnv(JSON.stringify(priv), addr);
let v = await login(env, addr);
check("ES256 owner verify 200", v.status === 200 && v.body.ok && v.body.role === "owner" && v.body.member === true, JSON.stringify({ role: v.body.role, member: v.body.member }));
const tok = v.body.token, [h, p] = tok.split(".");
check("token alg ES256 + role claim + 24h ttl", b64(h).alg === "ES256" && b64(p).role === "owner" && b64(p).exp - b64(p).iat === 86400, `alg=${b64(h).alg} ttl=${b64(p).exp - b64(p).iat}`);
let m = await post(env, "/membership", { address: addr }, { Authorization: "Bearer " + tok });
{ const mb = await m.json(); check("membership with ES256 token 200 role owner", m.status === 200 && mb.role === "owner", `status ${m.status} role=${mb.role}`); }
m = await post(env, "/membership", { address: addr }, { Authorization: "Bearer " + tok.slice(0, -3) + "aaa" });
check("tampered token → 401", m.status === 401, "status " + m.status);
m = await post(env, "/membership", { address: addr });
check("missing token → 401", m.status === 401, "status " + m.status);
// 2) ES256, guest (owner list empty)
env = mockEnv(JSON.stringify(priv), "");
v = await login(env, addr);
check("ES256 guest role", v.status === 200 && v.body.role === "guest" && v.body.member === false, JSON.stringify({ role: v.body.role }));
// 3) HS256 fallback (plain string secret)
env = mockEnv("plain-old-secret", addr);
v = await login(env, addr);
check("HS256 fallback still works", v.status === 200 && b64(v.body.token.split(".")[0]).alg === "HS256" && v.body.role === "owner", "alg=" + b64(v.body.token.split(".")[0]).alg);
m = await post(env, "/membership", { address: addr }, { Authorization: "Bearer " + v.body.token });
check("HS256 membership 200", m.status === 200);
// 4) cross-alg: ES256 token must be rejected by an HS256 env and vice versa
const hsTok = v.body.token;
env = mockEnv(JSON.stringify(priv), addr);
m = await post(env, "/membership", { address: addr }, { Authorization: "Bearer " + hsTok });
check("HS256 token rejected under ES256 key", m.status === 401, "status " + m.status);
console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);

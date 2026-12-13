// wcsub.js — 登录页 (app.js) 与会员页 (bucket.js) 共用的 WalletConnect 小工具。
// 为什么需要它: SDK 只在「发起配对的那一刻」登记会话话题的订阅; 页面一跳转 (登录页 → 会员页), 新页面上恢复出来的会话
// **没有订阅** → 签名请求发得出去、钱包也签了, 但应答永远回不到网页 (实测: 补订后 0.6 秒往返)。
// 中继连得慢时 (国内常见), 即使本地显示「已订阅」, 中继那头也可能还没生效 → 电脑端再用一次真实的只读往返 (probe) 确认。
window.WCSUB = {
  _sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  withTimeout: (pr, ms, label) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]),
  // 补订会话话题并等它出现在本地订阅表里
  async ensureSubscribed(p, timeoutMs = 10000) {
    try {
      const topic = p.session && p.session.topic;
      if (!topic) return false;
      const sub = p.client.core.relayer.subscriber;
      const has = () => (sub.topics || []).includes(topic);
      if (!has()) {
        await Promise.race([p.client.core.relayer.subscribe(topic), this._sleep(timeoutMs).then(() => { throw new Error("subscribe timeout"); })]);
      }
      for (let i = 0; i < 40 && !has(); i++) await this._sleep(250);
      return has();
    } catch (e) { console.warn("WCSUB.ensureSubscribed", e); return false; }
  },
  // 真实往返探测: 发一个钱包不会弹窗的只读请求, 收到应答 = 「发得出去、收得回来」此刻成立。
  // 返回 true/false; 会话没授权这类方法 (老会话) 时返回 null (无法探测)。
  async probe(p, timeoutMs = 6000, tries = 3) {
    const methods = ((p.session && p.session.namespaces.eip155.methods) || []);
    const m = ["net_version", "eth_blockNumber"].find((x) => methods.includes(x));
    if (!m) return null;
    for (let i = 0; i < tries; i++) {
      try { await this.withTimeout(p.request({ method: m, params: [] }), timeoutMs, "probe-timeout"); return true; }
      catch (e) { if (String(e && e.message) === "probe-timeout") { await this._sleep(1000); continue; } return null; }   // 被本地拒绝 (方法未授权等) → 视为无法探测
    }
    return false;
  },
  // 发签名请求前的统一准备: 补订 + (电脑端) 往返探测。返回 true = 可以发; false = 通道不通。
  async ready(p, { probe } = { probe: false }) {
    if (!(await this.ensureSubscribed(p))) return false;
    if (!probe) return true;
    const ok = await this.probe(p);
    if (ok === null) {                                   // 无法探测: 等中继连上后稍等片刻再发 (聊胜于无)
      for (let i = 0; i < 40 && !(p.client.core.relayer && p.client.core.relayer.connected); i++) await this._sleep(250);
      await this._sleep(1500);
      return !!(p.client.core.relayer && p.client.core.relayer.connected);
    }
    return ok;
  },
  // 发一个需要钱包应答的请求 (仅 WalletConnect 通道用): 中继不稳时应答会丢 (实测: 同一条会话上一秒的只读请求能回、下一秒的签名应答就丢),
  // → 每隔 retryMs 没应答就重发同一个请求 (钱包端最多再弹一次相同的确认), 总超时 timeoutMs。钱包明确拒绝 (非超时) 立刻抛出。
  async requestWithRetry(p, args, { timeoutMs = 120000, retryMs = 8000 } = {}) {
    const start = Date.now();
    for (let i = 0; ; i++) {
      const left = timeoutMs - (Date.now() - start);
      if (left <= 0) break;
      try { return await this.withTimeout(p.request(args), Math.min(retryMs, left), "__wc_retry__"); }
      catch (e) { if (String(e && e.message) !== "__wc_retry__") throw e; }   // 钱包拒绝/不支持 → 不重试
    }
    throw new Error("wallet-timeout");
  },
};

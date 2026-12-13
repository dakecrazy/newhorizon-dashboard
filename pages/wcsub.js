// wcsub.js — 登录页 (app.js) 与会员页 (bucket.js) 共用的 WalletConnect 小工具。
// 为什么需要它: SDK 只在「发起配对的那一刻」登记会话话题的订阅; 页面一跳转 (登录页 → 会员页), 新页面上恢复出来的会话
// **没有订阅** → 签名请求发得出去、钱包也签了, 但应答永远回不到网页 (实测: 补订后 0.6 秒往返)。
// 中继不稳时应答会丢 → 统一用 requestWithRetry 重发兜底 (不要用只读探测当闸门: 钱包是否应答探测方法没有保证)。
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
  // 发一个需要钱包应答的请求 (仅 WalletConnect 通道用): 中继不稳时应答会丢 (实测: 同一条会话上一秒的只读请求能回、下一秒的签名应答就丢),
  // → 每隔 retryMs 没应答就重发同一个请求 (钱包端最多再弹一次相同的确认), 总超时 timeoutMs。钱包明确拒绝 (非超时) 立刻抛出。
  async requestWithRetry(send, args, { timeoutMs = 120000, retryMs = 8000 } = {}) {
    const call = typeof send === "function" ? send : () => send.request(args);     // 传函数: 调用方自己决定链 / 话题 (如签名必须发在签名内容里的那条链上)
    const start = Date.now();
    for (let i = 0; ; i++) {
      const left = timeoutMs - (Date.now() - start);
      if (left <= 0) break;
      try { return await this.withTimeout(call(), Math.min(retryMs, left), "__wc_retry__"); }
      catch (e) { if (String(e && e.message) !== "__wc_retry__") throw e; }   // 钱包拒绝/不支持 → 不重试
    }
    throw new Error("wallet-timeout");
  },
};

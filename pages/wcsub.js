// wcsub.js — 登录页 (app.js) 与会员页 (bucket.js) 共用的 WalletConnect 小工具。
// 为什么需要它: SDK 只在「发起配对的那一刻」订阅会话话题; 页面一跳转 (登录页 → 会员页), 新页面上恢复出来的会话
// **没有订阅** → 签名请求发得出去、钱包也签了, 但应答永远回不到网页 (实测: 补订后 0.6 秒往返)。
window.WCSUB = {
  _sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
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
  withTimeout: (pr, ms, label) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]),
};

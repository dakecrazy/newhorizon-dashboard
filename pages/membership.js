// NEU membership: status check / pay 10 NEU for 30 days / poll confirmation. Shared by dashboard.html + member.html
const MEMBER_API = window.NH_API || "https://api.newhorizon.hk";
const MEMBER_TOKEN_KEY = "dashboardToken", MEMBER_ADDR_KEY = "dashboardAddress";

function memberSession() {
  const token = localStorage.getItem(MEMBER_TOKEN_KEY) || sessionStorage.getItem(MEMBER_TOKEN_KEY);
  const address = localStorage.getItem(MEMBER_ADDR_KEY) || sessionStorage.getItem(MEMBER_ADDR_KEY);
  return token && address ? { token, address } : null;
}

async function membershipStatus(session) {
  const r = await fetch(`${MEMBER_API}/membership`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session.token}` },
    body: JSON.stringify({ address: session.address })
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function shortAddr(a) { return a.slice(0, 6) + "…" + a.slice(-4); }
function fmtUntil(ms) { return ms ? new Date(ms).toISOString().slice(0, 10) : "—"; }

function transferCalldata(to, valueWei) {
  return "0xa9059cbb" + to.slice(2).toLowerCase().padStart(64, "0") + valueWei.toString(16).padStart(64, "0");
}

// Pays `status.feeNeu` NEU to `status.treasury`, then polls /membership until the Worker credits the month.
async function payMembership(status, setStatus) {
  if (!window.ethereum) { setStatus("MetaMask not detected. Open this page inside MetaMask."); return null; }
  const session = memberSession();
  if (!session) { setStatus("Sign in first."); return null; }
  const chain = await window.ethereum.request({ method: "eth_chainId" });
  if (chain !== "0x1") {
    try { await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1" }] }); }
    catch { setStatus("Please switch MetaMask to Ethereum mainnet."); return null; }
  }
  setStatus("Confirm the transfer in MetaMask…");
  const feeWei = BigInt(status.feeNeu) * 10n ** 18n;
  let txHash;
  try {
    txHash = await window.ethereum.request({
      method: "eth_sendTransaction",
      params: [{ from: session.address, to: status.token, data: transferCalldata(status.treasury, feeWei), value: "0x0" }]
    });
  } catch (e) {
    setStatus(e.code === 4001 ? "Cancelled in MetaMask." : "Transfer failed: " + (e.message || e)); return null;
  }
  setStatus(`Tx sent ${shortAddr(txHash)} — waiting for confirmation…`);
  for (let i = 0; i < 36; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const r = await fetch(`${MEMBER_API}/membership`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session.token}` },
      body: JSON.stringify({ address: session.address, txHash })
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) { setStatus(`Membership active until ${fmtUntil(j.until)}.`); return j; }
    if (r.status === 202) { setStatus(`Tx ${shortAddr(txHash)} pending on Ethereum…`); continue; }
    setStatus(j.error || `Failed (HTTP ${r.status})`); return null;
  }
  setStatus("Still pending after 3 minutes — the membership will activate once the tx is mined. Refresh later.");
  return null;
}

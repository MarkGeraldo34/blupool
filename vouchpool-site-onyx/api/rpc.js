// Vercel function: forwards queries and signed transactions from the site to a Gno RPC node.
// Settings (Vercel environment variables, all optional):
//   RPC_URL       main node (default: Onyx testnet)
//   RPC_FALLBACK  backup node tried for reads if the main one is slow or broken
// Only queries and the broadcasting of already-signed transactions are allowed.
// Keys never reach this function; the browser signs.

const READ = new Set(["abci_query", "status"]);
const ALLOWED = new Set(["abci_query", "status", "broadcast_tx_sync", "broadcast_tx_commit"]);
const DEFAULT_RPC = "https://rpc.onyx.testnets.gno.land:443";
const DEFAULT_FALLBACK = "https://rpc.latest.testnets.gno.land:443";

async function ask(target, body, ms) {
  const upstream = await fetch(target, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
  });
  const text = await upstream.text();
  let json;
  try { json = JSON.parse(text); } catch (e) {
    const err = new Error("not JSON (HTTP " + upstream.status + "): " + text.slice(0, 80).replace(/\s+/g, " "));
    err.html = true;
    throw err;
  }
  return { status: upstream.status, text, json };
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (req.method !== "POST") {
    res.status(405).send(JSON.stringify({ error: { message: "Use POST." } }));
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      res.status(400).send(JSON.stringify({ error: { message: "Request body is not valid JSON." } }));
      return;
    }
  }
  if (!body || !ALLOWED.has(body.method)) {
    res.status(403).send(JSON.stringify({ error: { message: "This method is not allowed." } }));
    return;
  }

  const main = process.env.RPC_URL || DEFAULT_RPC;
  const backup = process.env.RPC_FALLBACK || DEFAULT_FALLBACK;
  // Reads may be retried on a backup node. A transaction is only sent to the main node.
  const targets = READ.has(body.method) && backup !== main ? [main, backup] : [main];
  const ms = READ.has(body.method) ? 12000 : 28000;

  const notes = [];
  for (const t of targets) {
    try {
      const r = await ask(t, body, ms);
      if (r.status >= 500) throw new Error("HTTP " + r.status);
      res.status(r.status).send(r.text);
      return;
    } catch (e) {
      console.error("rpc: " + t + " failed:", e && e.message);
      notes.push(t.replace(/^https:\/\//, "").replace(/:443$/, "") + ": " + String((e && e.message) || e).slice(0, 90));
    }
  }
  const hint = process.env.VERIFY_DEBUG === "1" ? " [" + notes.join(" | ") + "]" : "";
  res.status(502).send(JSON.stringify({ error: { message: "The chain node is busy or not answering. Try again in a moment." + hint } }));
};

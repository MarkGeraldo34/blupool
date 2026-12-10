// Vercel function: forwards read-only queries from the site to a Gno RPC node.
// Set the RPC_URL environment variable in the Vercel project to change the node.
// Only queries and the broadcasting of already-signed transactions are allowed.
// Keys never reach this function; the browser signs.

const ALLOWED = new Set(["abci_query", "status", "broadcast_tx_sync", "broadcast_tx_commit"]);
const DEFAULT_RPC = "https://rpc.onyx.testnets.gno.land:443";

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

  const target = process.env.RPC_URL || DEFAULT_RPC;
  try {
    const upstream = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await upstream.text();
    try {
      JSON.parse(text);
    } catch (e) {
      // The node (or a wrong RPC_URL) answered with something that is not JSON.
      console.error("rpc: non-JSON reply", upstream.status, text.slice(0, 200));
      const hint = process.env.VERIFY_DEBUG === "1" ? " [HTTP " + upstream.status + " from " + target + ": " + text.slice(0, 80).replace(/\s+/g, " ") + "]" : "";
      res.status(502).send(JSON.stringify({ error: { message: "The chain node sent back something unreadable." + hint } }));
      return;
    }
    res.status(upstream.status).send(text);
  } catch (e) {
    console.error("rpc: fetch failed", e && e.message);
    const hint = process.env.VERIFY_DEBUG === "1" ? " [" + String((e && e.message) || e).slice(0, 120) + "]" : "";
    res.status(502).send(JSON.stringify({ error: { message: "Could not reach the chain node." + hint } }));
  }
};

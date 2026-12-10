// Vercel function: forwards read-only queries from the site to a Gno RPC node.
// Set the RPC_URL environment variable in the Vercel project to change the node.
// Only queries and the broadcasting of already-signed transactions are allowed.
// Keys never reach this function; the browser signs.

const ALLOWED = new Set(["abci_query", "status", "broadcast_tx_sync", "broadcast_tx_commit"]);
const DEFAULT_RPC = "https://rpc.latest.testnets.gno.land:443";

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
    res.status(upstream.status).send(text);
  } catch (e) {
    res.status(502).send(JSON.stringify({ error: { message: "Could not reach the chain node." } }));
  }
};

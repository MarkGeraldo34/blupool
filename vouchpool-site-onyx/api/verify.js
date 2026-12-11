// Vercel function: turns a Telegram Mini App check into an on-chain "eligible" mark.
//
// Settings (Vercel environment variables):
//   TELEGRAM_BOT_TOKEN   the bot token from BotFather (secret)
//   VERIFIER_MNEMONIC    24-word phrase of the verifier account (secret)
//   ID_HASH_SECRET       a long random string used to hash Telegram IDs (secret)
//   TG_ID_CUTOFF         highest Telegram ID that counts as "4 years old" (estimate)
//   REALM_PATH           realm path, e.g. gno.land/r/g1.../vouchpool2
//   RPC_URL              node address (default: Onyx testnet)
//   CHAIN_ID             default onyx-1 (unused for signing, shown in errors only)
//   SPONSOR_UGNOT        optional: gas money sent to a newly verified address (default 0)

const { validAddress, checkInitData, idHash, oldEnough } = require("./_lib");

const DEFAULT_RPC = "https://rpc.onyx.testnets.gno.land:443";
const FEE = { gas_wanted: 20000000n, gas_fee: "1000000ugnot" };

function send(res, code, body) {
  res.status(code).setHeader("Content-Type", "application/json");
  res.send(JSON.stringify(body));
}

function chainError(res) {
  return res.deliver_tx && res.deliver_tx.ResponseBase && res.deliver_tx.ResponseBase.Error
    ? (res.deliver_tx.ResponseBase.Log || "rejected")
    : res.check_tx && res.check_tx.ResponseBase && res.check_tx.ResponseBase.Error
      ? (res.check_tx.ResponseBase.Log || "rejected") : "";
}

async function openVerifier(env) {
  const { GnoWallet, GnoJSONRPCProvider } = require("./_gno.js");
  const wallet = await GnoWallet.fromMnemonic(env.VERIFIER_MNEMONIC);
  // Try the main node, then the backup, giving each 8 seconds to answer.
  const nodes = [env.RPC_URL || DEFAULT_RPC, env.RPC_FALLBACK || "https://rpc.latest.testnets.gno.land:443"];
  let last;
  for (const url of nodes) {
    try {
      const provider = await Promise.race([
        GnoJSONRPCProvider.create(url),
        new Promise((_, no) => setTimeout(() => no(new Error("node " + url + " did not answer in 8 seconds")), 8000)),
      ]);
      wallet.connect(provider);
      return wallet;
    } catch (e) { last = e; }
  }
  throw last;
}

async function handle(req, res, env, deps) {
  deps = deps || {};
  if (req.method !== "POST") return send(res, 405, { error: "Use POST." });
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body) return send(res, 400, { error: "Send JSON with initData and address." });

  if (!env.TELEGRAM_BOT_TOKEN || !env.VERIFIER_MNEMONIC || !env.ID_HASH_SECRET || !env.REALM_PATH || !env.TG_ID_CUTOFF) {
    return send(res, 503, { error: "The verifier is not set up yet." });
  }
  if (!validAddress(body.address)) return send(res, 400, { error: "That is not a valid address." });

  const now = Math.floor(Date.now() / 1000);
  const chk = checkInitData(body.initData, env.TELEGRAM_BOT_TOKEN, now, 600);
  if (!chk.ok) {
    const msg = chk.reason === "stale" ? "This check expired. Close the Mini App and open it again."
      : chk.reason === "missing" ? "Open this page from the Telegram bot so it can see your account."
      : "Telegram could not confirm who you are.";
    return send(res, 401, { error: msg });
  }

  const cutoff = Number(env.TG_ID_CUTOFF);
  if (!oldEnough(chk.user.id, cutoff)) {
    return send(res, 200, { verified: false, reason: "too_new", message: "This Telegram account looks newer than 4 years, so it cannot vouch." });
  }

  const hash = idHash(env.ID_HASH_SECRET, chk.user.id);
  try {
    const wallet = await (deps.openVerifier || openVerifier)(env);
    const out = await wallet.callMethod(env.REALM_PATH, "MarkEligible", [body.address, hash],
      (deps.endpoint || "broadcast_tx_commit"), undefined, undefined, FEE);
    const bad = chainError(out);
    if (bad) {
      if (/already linked to another address/.test(bad)) {
        return send(res, 409, { verified: false, reason: "account_used", message: "This Telegram account is already linked to a different address." });
      }
      if (/already linked to another Telegram account/.test(bad)) {
        return send(res, 409, { verified: false, reason: "address_used", message: "This address is already linked to a different Telegram account." });
      }
      return send(res, 502, { error: "The chain rejected the verification." });
    }
    let funded = false;
    const sponsor = Number(env.SPONSOR_UGNOT || 0);
    if (sponsor > 0) {
      try {
        const bal = await (deps.balanceOf ? deps.balanceOf(wallet, body.address) : wallet.getProvider().getBalance(body.address, "ugnot"));
        if (bal < sponsor) {
          const t = await wallet.transferFunds(body.address, new Map([["ugnot", sponsor]]), (deps.endpoint || "broadcast_tx_commit"), FEE);
          funded = !chainError(t);
        }
      } catch (e) { /* the mark already succeeded; funding is a bonus */ }
    }
    return send(res, 200, { verified: true, funded });
  } catch (e) {
    console.error("verify failed:", e && e.stack ? e.stack : e);
    const out = { error: "Could not reach the chain. Try again in a moment." };
    // Set VERIFY_DEBUG=1 in Vercel while setting up to see the real reason. Remove it afterwards.
    if (env.VERIFY_DEBUG === "1") out.detail = String((e && e.message) || e).slice(0, 200);
    return send(res, 502, out);
  }
}

module.exports = async (req, res) => handle(req, res, process.env);
module.exports.handle = handle;

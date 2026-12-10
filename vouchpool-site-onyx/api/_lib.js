// Pure helpers for the verifier. No network, no secrets stored here.
const crypto = require("crypto");

const ADDRESS_RE = /^g1[0-9a-z]{38}$/;

function validAddress(a) {
  return typeof a === "string" && ADDRESS_RE.test(a);
}

// Telegram signs the Mini App's initData with the bot token.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
// Returns { ok:true, user, authDate } or { ok:false, reason }.
function checkInitData(initData, botToken, nowSec, maxAgeSec) {
  if (typeof initData !== "string" || !initData || initData.length > 4096) return { ok: false, reason: "missing" };
  if (!botToken) return { ok: false, reason: "server" };
  let params;
  try { params = new URLSearchParams(initData); } catch (e) { return { ok: false, reason: "format" }; }
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: "format" };
  params.delete("hash");
  const lines = [];
  for (const [k, v] of params.entries()) lines.push(k + "=" + v);
  lines.sort();
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const expect = crypto.createHmac("sha256", secret).update(lines.join("\n")).digest();
  const given = Buffer.from(hash, "hex");
  if (given.length !== expect.length || !crypto.timingSafeEqual(given, expect)) return { ok: false, reason: "signature" };
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || authDate <= 0) return { ok: false, reason: "format" };
  if (nowSec - authDate > maxAgeSec || authDate - nowSec > 300) return { ok: false, reason: "stale" };
  let user;
  try { user = JSON.parse(params.get("user") || ""); } catch (e) { return { ok: false, reason: "format" }; }
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) return { ok: false, reason: "format" };
  if (user.is_bot) return { ok: false, reason: "bot" };
  return { ok: true, user: { id: user.id }, authDate };
}

// Keyed hash of the Telegram ID. A plain hash of a number is easy to reverse by
// trying every ID, so it is keyed with a secret that only the server knows.
function idHash(secret, telegramId) {
  return crypto.createHmac("sha256", secret).update("tg:" + String(telegramId)).digest("hex");
}

// Telegram does not publish creation dates. Lower IDs belong to older accounts,
// so the rule is: ID at or below a cutoff you choose counts as old enough.
// This is an estimate, not proof.
function oldEnough(telegramId, cutoff) {
  return Number.isSafeInteger(cutoff) && cutoff > 0 && telegramId <= cutoff;
}

module.exports = { validAddress, checkInitData, idHash, oldEnough };

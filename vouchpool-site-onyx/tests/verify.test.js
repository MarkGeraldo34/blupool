const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { validAddress, checkInitData, idHash, oldEnough } = require("../api/_lib");
const { handle } = require("../api/verify");

const TOKEN = "123456:TEST-TOKEN";
const ADDR = "g1vrc6dsddhzslkw6d4dpw7j8k9k5hjp76g9m9d7";

// Builds initData the way Telegram does.
function sign(fields, token) {
  const lines = Object.entries(fields).map(([k, v]) => k + "=" + v).sort();
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  const hash = crypto.createHmac("sha256", secret).update(lines.join("\n")).digest("hex");
  const p = new URLSearchParams(fields); p.set("hash", hash);
  return p.toString();
}
const now = () => Math.floor(Date.now() / 1000);
const initFor = (id, extra) => sign(Object.assign({ auth_date: String(now()), query_id: "AAA", user: JSON.stringify({ id, first_name: "A" }) }, extra || {}), TOKEN);

test("address check", () => {
  assert.ok(validAddress(ADDR));
  assert.ok(!validAddress("g1short"));
  assert.ok(!validAddress("cosmos1vrc6dsddhzslkw6d4dpw7j8k9k5hjp76g9m9d7"));
  assert.ok(!validAddress(null));
});

test("initData accepted when signed with the bot token", () => {
  const r = checkInitData(initFor(1500000000), TOKEN, now(), 600);
  assert.ok(r.ok); assert.strictEqual(r.user.id, 1500000000);
});
test("initData rejected: wrong token, tampered, stale, missing, bot", () => {
  assert.strictEqual(checkInitData(initFor(5), "other:token", now(), 600).reason, "signature");
  const good = initFor(5);
  assert.strictEqual(checkInitData(good.replace("%22id%22%3A5", "%22id%22%3A6"), TOKEN, now(), 600).reason, "signature");
  const old = sign({ auth_date: String(now() - 5000), user: JSON.stringify({ id: 5 }) }, TOKEN);
  assert.strictEqual(checkInitData(old, TOKEN, now(), 600).reason, "stale");
  assert.strictEqual(checkInitData("", TOKEN, now(), 600).reason, "missing");
  const bot = sign({ auth_date: String(now()), user: JSON.stringify({ id: 5, is_bot: true }) }, TOKEN);
  assert.strictEqual(checkInitData(bot, TOKEN, now(), 600).reason, "bot");
});

test("hash is keyed, 64 hex, stable and differs per id and per key", () => {
  const a = idHash("k1", 42), b = idHash("k1", 43), c = idHash("k2", 42);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.strictEqual(a, idHash("k1", 42));
  assert.notStrictEqual(a, b); assert.notStrictEqual(a, c);
});

test("age rule", () => {
  assert.ok(oldEnough(100, 200)); assert.ok(oldEnough(200, 200));
  assert.ok(!oldEnough(201, 200)); assert.ok(!oldEnough(1, NaN));
});

// ---- handler, with a fake chain
function resp() { const r = { code: 0, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; }; r.setHeader = (k, v) => { r.headers[k] = v; return r; };
  r.send = (b) => { r.body = JSON.parse(b); return r; }; return r; }
const ENV = { TELEGRAM_BOT_TOKEN: TOKEN, VERIFIER_MNEMONIC: "x", ID_HASH_SECRET: "s3cret", REALM_PATH: "gno.land/r/g1x/vouchpool2", TG_ID_CUTOFF: "2000000000", SPONSOR_UGNOT: "0" };
function fakeWallet(log, errLog) {
  return { callMethod: async (path, fn, args) => { log.push({ path, fn, args }); return errLog ? { deliver_tx: { ResponseBase: { Error: {}, Log: errLog } } } : { deliver_tx: { ResponseBase: { Error: null } } }; },
    transferFunds: async (to, funds) => { log.push({ fn: "transfer", to, funds: [...funds] }); return { deliver_tx: { ResponseBase: { Error: null } } }; } };
}
const call = (body, env, deps) => { const r = resp(); return handle({ method: "POST", body }, r, env || ENV, deps).then(() => r); };

test("handler: old account is marked with a keyed hash and never the raw id", async () => {
  const log = [];
  const r = await call({ initData: initFor(1500000000), address: ADDR }, ENV, { openVerifier: async () => fakeWallet(log) });
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.verified, true);
  assert.strictEqual(log[0].fn, "MarkEligible");
  assert.strictEqual(log[0].args[0], ADDR);
  assert.strictEqual(log[0].args[1], idHash("s3cret", 1500000000));
  assert.ok(!JSON.stringify(log).includes("1500000000"));
});
test("handler: too-new account is refused and the chain is not called", async () => {
  const log = [];
  const r = await call({ initData: initFor(7000000000), address: ADDR }, ENV, { openVerifier: async () => fakeWallet(log) });
  assert.strictEqual(r.body.verified, false); assert.strictEqual(log.length, 0);
});
test("handler: forged initData is refused", async () => {
  const log = [];
  const r = await call({ initData: sign({ auth_date: String(now()), user: JSON.stringify({ id: 1 }) }, "wrong:token"), address: ADDR }, ENV, { openVerifier: async () => fakeWallet(log) });
  assert.strictEqual(r.code, 401); assert.strictEqual(log.length, 0);
});
test("handler: realm refusal for a reused Telegram account becomes a clear 409", async () => {
  const r = await call({ initData: initFor(5), address: ADDR }, ENV, { openVerifier: async () => fakeWallet([], "panic: this Telegram account is already linked to another address") });
  assert.strictEqual(r.code, 409); assert.strictEqual(r.body.reason, "account_used");
});
test("handler: not configured, bad address, wrong method", async () => {
  assert.strictEqual((await call({ initData: "x", address: ADDR }, {})).code, 503);
  assert.strictEqual((await call({ initData: "x", address: "nope" }, ENV)).code, 400);
  const r = resp(); await handle({ method: "GET" }, r, ENV); assert.strictEqual(r.code, 405);
});
test("handler: never sends GNOT to a voucher, even if SPONSOR_UGNOT is set", async () => {
  const env = Object.assign({}, ENV, { SPONSOR_UGNOT: "2000000" });
  const log = [];
  const r = await call({ initData: initFor(5), address: ADDR }, env, { openVerifier: async () => fakeWallet(log), balanceOf: async () => 0 });
  assert.ok(!log.some((l) => l.fn === "transfer"));
  assert.strictEqual(r.body.funded, false);
});

test("handler: net mainnet uses the mainnet node and never the testnet backup", async () => {
  let seen = null;
  const calls = [];
  const wallet = { callMethod: async (path, fn) => { calls.push(path + "." + fn); return { deliver_tx: { ResponseBase: {} } }; } };
  const r = await call({ initData: initFor(5), address: ADDR, net: "mainnet" }, ENV, { openVerifier: async (e) => { seen = e; return wallet; } });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(seen.RPC_URL, "https://rpc.gno.land:443");
  assert.strictEqual(seen._net, "mainnet");
  assert.ok(calls[0].endsWith(".MarkEligible"));
  seen = null;
  await call({ initData: initFor(5), address: ADDR }, ENV, { openVerifier: async (e) => { seen = e; return wallet; } });
  assert.notStrictEqual(seen._net, "mainnet");
});

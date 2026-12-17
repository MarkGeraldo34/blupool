(function () {
  "use strict";

  var C = window.VOUCHPOOL_CONFIG;

  // Which network the site shows: ?net=mainnet or ?net=testnet in the address, else the last choice, else testnet.
  var NET = (function () {
    var n = C.defaultNetwork || "testnet";
    try {
      var q = /[?&]net=(mainnet|testnet)\b/.exec(location.search);
      if (q) { n = q[1]; localStorage.setItem("blupool-net", n); }
      else { var saved = localStorage.getItem("blupool-net"); if (saved === "mainnet" || saved === "testnet") n = saved; }
    } catch (e) { /* storage blocked: use the default */ }
    return C.networks && C.networks[n] ? n : "testnet";
  })();
  if (C.networks && C.networks[NET]) Object.keys(C.networks[NET]).forEach(function (k) { C[k] = C.networks[NET][k]; });
  if (NET === "mainnet") C.proxyPath = C.proxyPath + "?net=mainnet";
  function switchNet(n) { location.href = location.pathname + "?net=" + n + location.hash; }
  var UG = 1000000; // ugnot per GNOT
  var app = document.getElementById("app");
  var state = { address: "", me: null, mode: "", balance: null, fresh: "", locked: false };
  var renderToken = 0;

  // ---------------------------------------------------------------- helpers

  // Builds DOM nodes. Text is always set with textContent, never as HTML,
  // because posts are written by strangers.
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.indexOf("on") === 0) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach(function (kid) {
      if (kid === null || kid === undefined || kid === false) return;
      el.appendChild(typeof kid === "string" ? document.createTextNode(kid) : kid);
    });
    return el;
  }

  function short(addr) {
    return addr && addr.length > 14 ? addr.slice(0, 7) + "…" + addr.slice(-5) : addr || "";
  }

  // A Gno address is "g1" then 38 letters and digits. Catch a full one, or a long g1… run that is nearly one.
  function hasWalletAddress(text) {
    return /(^|[^a-z0-9])g1[a-z0-9]{30,}/i.test(String(text || ""));
  }

  function gnot(ugnot) {
    return Number((ugnot / UG).toFixed(6)).toString() + " GNOT";
  }

  // Blupool keeps 2% of each released deposit (newer realm only). The chain
  // reports the exact fee when it has one; otherwise it is worked out the same way the realm does.
  var FEE_BPS = 200;
  function feeOf(d) {
    var amount = typeof d === "number" ? d : d.amount;
    if (typeof d === "object" && typeof d.fee === "number") return d.fee;
    return V3 ? Math.floor(amount * FEE_BPS / 10000) : 0;
  }

  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  function ago(sec, now) {
    var d = Math.max(0, now - sec);
    if (d < 90) return "just now";
    if (d < 5400) return Math.round(d / 60) + " min ago";
    if (d < 129600) return Math.round(d / 3600) + " h ago";
    return Math.round(d / 86400) + " days ago";
  }

  function left(sec, now) {
    var d = sec - now;
    if (d <= 0) return "Expired";
    if (d < 5400) return "Expires in " + Math.max(1, Math.round(d / 60)) + " min";
    if (d < 129600) return "Expires in " + Math.round(d / 3600) + " h";
    return "Expires in " + Math.round(d / 86400) + " days";
  }

  function toast(msg, bad) {
    var box = document.getElementById("toasts");
    var t = h("div", { class: "toast" + (bad ? " bad" : ""), text: msg });
    box.appendChild(t);
    setTimeout(function () { t.remove(); }, bad ? 9000 : 4500);
  }

  function copy(text, okMsg) {
    var done = function () { toast(okMsg || "Copied."); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { toast("Copy failed. Select the text and copy it by hand.", true); });
    } else {
      toast("Copy is not available in this browser.", true);
    }
  }

  // ------------------------------------------------------------- chain reads

  async function read(path) {
    var res;
    try {
      res = await fetch(C.proxyPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "abci_query",
          params: { path: "vm/qrender", data: btoa(C.realm + ":" + path) }
        })
      });
    } catch (e) {
      throw new Error("Could not reach the site's chain reader.");
    }
    var json;
    try { json = await res.json(); } catch (e) { throw new Error("The chain reader sent back something unreadable."); }
    if (!res.ok || json.error) {
      throw new Error((json.error && (json.error.message || json.error.data)) || "The chain reader returned an error.");
    }
    var r = json.result && json.result.response;
    var base = r && (r.ResponseBase || r);
    if (!base) throw new Error("The chain reply had an unexpected shape.");
    if (base.Error) throw new Error("The realm did not answer. Check the realm path in config.js and that it is deployed.");
    var bytes = Uint8Array.from(atob(base.Data || ""), function (c) { return c.charCodeAt(0); });
    var text = new TextDecoder().decode(bytes);
    try { return JSON.parse(text); } catch (e) { throw new Error("The realm answered, but not with data this site understands. Redeploy the latest realm files."); }
  }

  // ----------------------------------------------------------------- wallet
  // Two ways to sign in:
  //  "adena": the Adena browser extension holds the key.
  //  "local": a key made in this page. Its 24-word phrase is kept in this
  //           browser's storage on this device, and the site signs for it.

  var KEY_STORE = "vp_phrase";
  var MODE_STORE = "vp_mode";
  var ENC_STORE = "vp_enc";   // the phrase, encrypted with the owner's password
  var ADDR_STORE = "vp_addr"; // the address, so the account can be shown while locked
  var lib = null;       // the Gno client bundle, loaded only when needed
  var localWallet = null;

  function store(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function stored(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }

  function adenaReady() { return !!window.adena; }

  function loadLib() {
    if (window.GnoClient) { lib = window.GnoClient; return Promise.resolve(lib); }
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "gnoclient.js";
      s.onload = function () { lib = window.GnoClient; lib ? resolve(lib) : reject(new Error("The signing code did not start.")); };
      s.onerror = function () { reject(new Error("Could not load the signing code. Check your connection and try again.")); };
      document.head.appendChild(s);
    });
  }

  async function openLocal(phrase) {
    await loadLib();
    var w = await lib.GnoWallet.fromMnemonic(phrase);
    localWallet = w;
    providerReady = false;
    return w;
  }

  // The chain connection is made only when something needs it, so signing in
  // is instant and works before any network call.
  var providerReady = false;
  async function ensureProvider() {
    if (providerReady || !localWallet) return;
    localWallet.connect(await lib.GnoJSONRPCProvider.create(location.origin + C.proxyPath));
    providerReady = true;
  }

  async function createLocal() {
    await loadLib();
    var phrase = lib.newMnemonic();
    var w = await openLocal(phrase);
    store(KEY_STORE, phrase); store(ENC_STORE, null); store(ADDR_STORE, null);
    store(MODE_STORE, "local");
    state.mode = "local"; state.locked = false;
    state.address = await w.getAddress();
    state.fresh = phrase; // shown once on the account page
    refreshMe().then(drawWallet);
  }

  async function restoreLocal(phrase) {
    phrase = String(phrase || "").trim().toLowerCase().replace(/\s+/g, " ");
    await loadLib();
    if (!lib.validMnemonic(phrase)) throw new Error("That is not a valid 24-word phrase. Check the spelling and the word order.");
    var w = await openLocal(phrase);
    store(KEY_STORE, phrase); store(ENC_STORE, null); store(ADDR_STORE, null);
    store(MODE_STORE, "local");
    state.mode = "local"; state.locked = false;
    state.address = await w.getAddress();
    refreshMe().then(drawWallet);
  }

  async function connectAdena() {
    if (!adenaReady()) {
      toast("No Adena wallet found. Install the extension and reload, or create an account here instead.", true);
      return;
    }
    try {
      await window.adena.AddEstablish(C.appName);
      var acc = await window.adena.GetAccount();
      var addr = acc && ((acc.data && acc.data.address) || acc.address);
      if (!addr) throw new Error("The wallet did not return an address.");
      state.mode = "adena";
      state.address = addr;
      store(MODE_STORE, "adena");
      await refreshMe();
      toast("Wallet connected.");
    } catch (e) {
      toast("Could not connect the wallet: " + (e && e.message ? e.message : "request was declined."), true);
    }
    drawWallet();
    route();
  }

  function signOut() {
    state.address = ""; state.me = null; state.mode = ""; state.balance = null; localWallet = null; state.fresh = "";
    store(MODE_STORE, null);
    drawWallet();
    route();
  }

  // Password protection. The phrase is encrypted in this browser with a key made from the owner's
  // password (PBKDF2 + AES-GCM). Without the password the stored data cannot be turned back into the phrase.
  function b64(buf) { var a = new Uint8Array(buf), t = ""; for (var i = 0; i < a.length; i++) t += String.fromCharCode(a[i]); return btoa(t); }
  function unb64(t) { var r = atob(t), a = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i); return a; }
  async function pwKey(pw, salt) {
    var base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: salt, iterations: 200000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  function isProtected() { return !!stored(ENC_STORE); }
  async function encryptPhrase(phrase, pw) {
    var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    var c = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, await pwKey(pw, salt), new TextEncoder().encode(phrase));
    return JSON.stringify({ s: b64(salt), i: b64(iv), c: b64(c) });
  }
  async function decryptPhrase(pw) {
    var o = JSON.parse(stored(ENC_STORE));
    var p = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(o.i) }, await pwKey(pw, unb64(o.s)), unb64(o.c));
    return new TextDecoder().decode(p);
  }
  // Turn the plain stored phrase into an encrypted one. The plain copy is deleted.
  async function protectWith(pw) {
    var phrase = stored(KEY_STORE);
    if (!phrase) throw new Error("No key to protect.");
    store(ENC_STORE, await encryptPhrase(phrase, pw));
    store(ADDR_STORE, state.address);
    store(KEY_STORE, null);
    state.locked = false;
  }
  // Check the password and, if it is right, load the key for this visit only.
  async function unlockWith(pw) {
    var phrase;
    try { phrase = await decryptPhrase(pw); } catch (e) { throw new Error("Wrong password."); }
    var w = await openLocal(phrase);
    state.mode = "local"; state.address = await w.getAddress(); state.locked = false;
    unlockedPhrase = phrase;
    return w;
  }
  var unlockedPhrase = "";
  var viewAccountKeep = false;
  function lockNow() { localWallet = null; unlockedPhrase = ""; providerReady = false; state.locked = true; state.balance = null; }

  function forgetKey() {
    store(KEY_STORE, null);
    store(ENC_STORE, null);
    store(ADDR_STORE, null);
    state.locked = false; unlockedPhrase = "";
    signOut();
  }

  // On page load: pick up where this browser left off.
  async function resume() {
    var mode = stored(MODE_STORE);
    var phrase = stored(KEY_STORE);
    if (mode === "local" && !phrase && isProtected() && stored(ADDR_STORE)) {
      // Protected account: show it, but it cannot sign until the password is typed.
      state.mode = "local"; state.address = stored(ADDR_STORE); state.locked = true;
      refreshMe().then(drawWallet);
      return;
    }
    if (mode === "local" && phrase) {
      try {
        var w = await openLocal(phrase);
        state.mode = "local";
        state.address = await w.getAddress();
        refreshMe().then(drawWallet);
        refreshBalance();
      } catch (e) { /* stay signed out; the account page explains */ }
    }
  }

  async function refreshBalance() {
    if (state.mode !== "local" || !localWallet) { state.balance = null; return; }
    try { await ensureProvider(); state.balance = await localWallet.getBalance("ugnot"); } catch (e) { state.balance = null; }
    drawWallet();
  }

  async function refreshMe() {
    state.me = null;
    if (!state.address) return;
    try { state.me = await read("api/me/" + state.address); } catch (e) { state.me = null; }
  }

  function drawWallet() {
    var box = document.getElementById("wallet");
    box.textContent = "";
    if (!state.address) {
      box.appendChild(h("a", { class: "btn small", href: "#/account", text: "Sign in" }));
      return;
    }
    var label = "Your account" + (state.locked ? " (locked)" : "") + (state.me ? ": " + plural(state.me.points, "point", "points") : "");
    var ico = h("a", { class: "wallet-ico", href: "#/account", "aria-label": label, title: label });
    ico.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 7.5V17a2 2 0 0 0 2 2h12.5a1.5 1.5 0 0 0 1.500-1.500v-8A1.500 1.500 0 0 0 18.500 8H6.500A2.500 2.500 0 0 1 4 5.500" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16.200" cy="13.500" r="1.200" fill="currentColor"/></svg>';
    box.appendChild(ico);
  }

  function gnokeyCommand(func, args, sendUg) {
    var parts = ['gnokey maketx call', '-pkgpath "' + C.realm + '"', '-func "' + func + '"'];
    args.forEach(function (a) { parts.push('-args "' + String(a).replace(/"/g, '\\"') + '"'); });
    if (sendUg) parts.push('-send "' + sendUg + 'ugnot"');
    parts.push("-gas-fee " + C.gasFee + "ugnot", "-gas-wanted " + C.gasWanted,
      "-chainid " + C.chainId, '-remote "' + C.publicRpc + '"', "-broadcast", "YOUR_KEY_NAME");
    return parts.join(" \\\n  ");
  }

  async function callRealm(func, args, sendUg) {
    if (!state.address) throw new Error("Sign in first.");
    if (state.mode === "local") {
      if (state.locked) throw new Error("Your account is locked. Open the Account page and type your password.");
      if (!localWallet) throw new Error("Your key is not loaded. Open the Account page.");
      await ensureProvider();
      var funds = sendUg ? new Map([["ugnot", Number(sendUg)]]) : undefined;
      var res;
      try {
        res = await localWallet.callMethod(
          C.realm, func, args.map(String), lib.TransactionEndpoint.BROADCAST_TX_COMMIT,
          funds, undefined, { gas_wanted: BigInt(C.gasWanted), gas_fee: C.gasFee + "ugnot" }
        );
      } catch (e) {
        var m = String((e && e.message) || e);
        if (/insufficient|not exist|unknown address|account/i.test(m)) {
          throw new Error(C.real ? "This account has no GNOT yet. Open the Account page, send a little GNOT to your address, then try again." : "This account has no GNOT yet. Open the Account page and get free testnet GNOT, then try again.");
        }
        throw new Error(m);
      }
      var bad = (res.check_tx && res.check_tx.ResponseBase && res.check_tx.ResponseBase.Error) ||
                (res.deliver_tx && res.deliver_tx.ResponseBase && res.deliver_tx.ResponseBase.Error);
      if (bad) {
        var log = (res.deliver_tx && res.deliver_tx.ResponseBase && res.deliver_tx.ResponseBase.Log) ||
                  (res.check_tx && res.check_tx.ResponseBase && res.check_tx.ResponseBase.Log) || "";
        throw new Error(cleanLog(log) || "The chain rejected the transaction.");
      }
      refreshBalance();
      return res;
    }
    if (!adenaReady()) throw new Error("No wallet found. Sign in on the Account page.");
    var message = {
      type: "/vm.m_call",
      value: {
        caller: state.address,
        send: sendUg ? sendUg + "ugnot" : "",
        pkg_path: C.realm,
        func: func,
        args: args.map(String)
      }
    };
    var out = await window.adena.DoContract({ messages: [message], gasFee: C.gasFee, gasWanted: C.gasWanted });
    if (out && out.status && out.status !== "success") {
      throw new Error(out.message || "The wallet reported that the transaction failed.");
    }
    return out;
  }

  // Realm panics come back wrapped in stack text. Keep the part a person can read.
  function cleanLog(log) {
    var m = /panic:\s*([^\n]+)/i.exec(log) || /Error:\s*([^\n]+)/i.exec(log);
    return (m ? m[1] : String(log).split("\n")[0]).slice(0, 240);
  }

  // One button that sends a transaction, plus a fallback that copies the gnokey command.
  function actionButtons(label, func, args, sendUg, onDone, opts) {
    opts = opts || {};
    var note = h("p", { class: "form-note", "aria-live": "polite" });
    var btn = h("button", { class: "btn" + (opts.cls ? " " + opts.cls : ""), type: "button", text: label });
    if (opts.disabledReason) { btn.disabled = true; note.textContent = opts.quiet ? "" : opts.disabledReason; }
    btn.addEventListener("click", async function () {
      if (typeof args === "function") {
        var built = args();
        if (built.error) { note.className = "form-note bad"; note.textContent = built.error; return; }
        func = built.func || func; sendUg = built.send; var a = built.args; return go(a);
      }
      return go(args);
    });
    async function go(a) {
      btn.disabled = true;
      note.className = "form-note";
      note.textContent = (state.mode === "local" ? "Sending to the chain…" : "Waiting for your wallet to confirm…");
      try {
        await callRealm(func, a, sendUg);
        note.textContent = "";
        toast(opts.done || (label + ": done. It can take a few seconds to show up."));
        setTimeout(function () { refreshMe().then(drawWallet); onDone && onDone(); }, 2500);
      } catch (e) {
        note.className = "form-note bad";
        note.textContent = (e && e.message) || "That did not go through.";
        btn.disabled = false;
      }
    }
    return h("div", { class: "action" }, [h("div", { class: "action-buttons" }, [btn]), note]);
  }

  // ------------------------------------------------------------ share links

  function postLink(id) { return location.origin + location.pathname + "#/post/" + id; }

  // Opens the post inside Telegram's Mini App when a bot link is configured.
  function telegramPostLink(id) {
    var base = (C.verifierUrl || "").replace(/\/+$/, "");
    return base ? base + "?startapp=post_" + id : "";
  }

  function sharePanel(post) {
    var web = postLink(post.id);
    var tg = telegramPostLink(post.id);
    var text = "Please look at this need on Blupool: " + post.title;
    var row = h("div", { class: "share-row" }, [
      h("button", { class: "btn small ghost", type: "button", text: "Copy link", onclick: function () { copy(web, "Link copied."); } })
    ]);
    row.appendChild(h("a", { class: "btn small ghost", target: "_blank", rel: "noopener noreferrer",
      href: "https://t.me/share/url?url=" + encodeURIComponent(tg || web) + "&text=" + encodeURIComponent(text), text: "Send on Telegram" }));
    return h("div", { class: "share" }, [row]);
  }

  var V3 = !!C.realmV3;
  // Name, contact and funding goal: needs the realm that stores them (vouchpool8 or newer).
  var DETAILS = !!C.postDetails;

  function okContact(c) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return true;
    var d = c.replace(/\D/g, "");
    return /^\+?[\d\s().-]+$/.test(c) && d.length >= 7 && d.length <= 15;
  }

  // SHA-256 of a file, as 64 lowercase hex characters. It is computed in the browser,
  // so the document itself is never uploaded anywhere.
  async function sha256File(file) {
    if (!(window.crypto && crypto.subtle)) throw new Error("This browser cannot fingerprint files. Use a current browser over https.");
    var buf = await file.arrayBuffer();
    var digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.prototype.map.call(new Uint8Array(digest), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }
  var MAX_PROOF_FILE = 25 * 1024 * 1024;

  function openSheet(dlg) { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", ""); }

  // A green check mark for money that has been released.
  function checkIcon() {
    var el = h("span", { class: "ok-check", "aria-hidden": "true" });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" focusable="false"><circle cx="10" cy="10" r="10" fill="currentColor"/><path d="M5.6 10.4l3 3 5.8-6.4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return el;
  }

  // ----------------------------------------------------------------- ladder

  // Each deposit is a rung, ordered by the vouch count that releases it.
  // The marker shows where the post stands now.
  function ladder(deposits, vouches, now, opts) {
    opts = opts || {};
    var rungs = deposits.slice().sort(function (a, b) { return a.threshold - b.threshold || a.id - b.id; });
    var ol = h("ol", { class: "ladder" });
    var placed = false;

    function marker() {
      return h("li", { class: "marker" }, [
        h("div", { class: "marker-dot", "aria-hidden": "true" }),
        h("div", { class: "marker-tag", text: plural(vouches, "vouch", "vouches") + " so far" })
      ]);
    }

    rungs.forEach(function (d) {
      if (!placed && d.threshold > vouches) { ol.appendChild(marker()); placed = true; }
      var st = d.status;
      if (st === "active" && now > d.expires) st = "expired";
      var line;
      if (st === "released") line = feeOf(d) > 0 ? "Released: " + gnot(d.amount - feeOf(d)) + " to the author, " + gnot(feeOf(d)) + " to Blupool." : "Released to the author.";
      else if (st === "reclaimed") line = "Returned to the donor.";
      else if (st === "expired") line = "Not released in time. The donor can take it back.";
      else if (opts.frozen && st === "active") line = "This post is frozen. The donor can take it back now.";
      else line = "Waiting for " + plural(d.threshold - vouches, "more vouch", "more vouches") + "." + (opts.noExpiry ? "" : " " + left(d.expires, now) + ".");

      var kids = [
        h("div", { class: "rung-amount", text: gnot(d.amount) }),
        h("div", { class: "rung-meta", text: "From " + short(d.donor) + ". Released at " + plural(d.threshold, "vouch", "vouches") + "." }),
        h("div", { class: "rung-state" }, st === "released" ? [checkIcon(), line] : [line])
      ];
      if (opts.canReclaim && opts.canReclaim(d) && (st === "expired" || (opts.frozen && st === "active"))) {
        kids.push(actionButtons("Reclaim " + gnot(d.amount), "Reclaim", [opts.postId, d.id], 0, opts.onDone));
      }
      ol.appendChild(h("li", { class: "rung", "data-state": st, "data-id": d.id }, [
        h("div", { class: "rung-num", text: String(d.threshold), "aria-hidden": "true" }),
        h("div", {}, kids)
      ]));
    });
    if (!placed) ol.appendChild(marker());
    return ol;
  }

  // ------------------------------------------------------------------ views

  function errorBlock(message, retry) {
    return h("div", { class: "error-block", role: "alert" }, [
      h("p", { text: message }),
      h("button", { class: "btn small", type: "button", onclick: retry, text: "Try again" })
    ]);
  }

  function heroDemo() {
    // One deposit at a time. When the first is released, a second can follow. After two, the post closes.
    var first = { id: 0, donor: "g1ama…demo1", amount: 3 * UG, threshold: 3 };
    var second = { id: 1, donor: "g1tun…demo2", amount: 1 * UG, threshold: 5 };
    var count = 2;
    var box = h("div", { class: "demo" });
    var prev = {};

    function draw() {
      var deps = [first].concat(count >= first.threshold ? [second] : []).map(function (s) {
        return { id: s.id, donor: s.donor, amount: s.amount, threshold: s.threshold,
          status: s.threshold <= count ? "released" : "active", expires: 4102444800 };
      });
      box.textContent = "";
      box.appendChild(h("h2", { text: "How a post fills up" }));
      box.appendChild(h("p", { class: "demo-note", text: "Example only. One donor at a time picks how many vouches must happen before their money moves." }));
      var l = ladder(deps, count, 0, { noExpiry: true });
      Array.prototype.forEach.call(l.querySelectorAll(".rung"), function (li) {
        var id = li.getAttribute("data-id");
        var now = li.getAttribute("data-state");
        if (prev[id] === "active" && now === "released") li.classList.add("pop");
        prev[id] = now;
      });
      box.appendChild(l);
      var done = count >= second.threshold;
      var line = done ? "Both deposits released. The post closes." : count >= first.threshold ? "First deposit released. One more can follow." : "One deposit is waiting.";
      box.appendChild(h("p", { class: "demo-status", text: line }));
      box.appendChild(h("button", {
        class: "btn small", type: "button", text: done ? "Start the example again" : "Add a vouch",
        onclick: function () { count = done ? 2 : count + 1; if (done) prev = {}; draw(); }
      }));
    }
    prev[first.id] = first.threshold <= count ? "released" : "active";
    draw();
    return box;
  }

  // ------------------------------------------------------ homepage guide
  // Flat illustrations drawn for Blupool: indigo, ochre and green on a pale panel.
  var ART = {
    post: '<svg viewBox="0 0 240 150" role="img" aria-label="A need with a proof stamp"><rect x="62" y="16" width="116" height="118" rx="12" fill="#fff" stroke="#243071" stroke-width="3"/><rect x="78" y="34" width="70" height="9" rx="4.500" fill="#243071"/><rect x="78" y="52" width="84" height="6" rx="3" fill="#c3c9e6"/><rect x="78" y="64" width="76" height="6" rx="3" fill="#c3c9e6"/><rect x="78" y="76" width="50" height="6" rx="3" fill="#c3c9e6"/><rect x="78" y="98" width="62" height="22" rx="11" fill="#f6e6b8" stroke="#e3a81c" stroke-width="2"/><path d="M88 109h8m4 0h22" stroke="#3b2a00" stroke-width="3" stroke-linecap="round"/><circle cx="168" cy="112" r="22" fill="#e3a81c"/><circle cx="168" cy="112" r="16" fill="none" stroke="#3b2a00" stroke-width="2" stroke-dasharray="3 3"/><path d="M160 112l6 6 11-13" fill="none" stroke="#3b2a00" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    lock: '<svg viewBox="0 0 240 150" role="img" aria-label="Coins going into a padlock"><path d="M92 66V50a28 28 0 0 1 56 0v16" fill="none" stroke="#243071" stroke-width="10" stroke-linecap="round"/><rect x="76" y="64" width="88" height="68" rx="14" fill="#243071"/><circle cx="120" cy="92" r="8" fill="#e3a81c"/><rect x="116.500" y="96" width="7" height="18" rx="3.500" fill="#e3a81c"/><g><circle cx="38" cy="50" r="15" fill="#e3a81c" stroke="#3b2a00" stroke-width="2"/><text x="38" y="56" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="16" fill="#3b2a00">G</text><circle cx="40" cy="92" r="15" fill="#e3a81c" stroke="#3b2a00" stroke-width="2"/><text x="40" y="98" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="16" fill="#3b2a00">G</text></g><path d="M62 72h-6m0 0l5-5m-5 5l5 5" fill="none" stroke="#3a4796" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><g fill="#c3c9e6"><rect x="182" y="40" width="34" height="8" rx="4"/><rect x="182" y="56" width="26" height="8" rx="4"/></g></svg>',
    vouch: '<svg viewBox="0 0 240 150" role="img" aria-label="Verified members vouching"><g><circle cx="58" cy="50" r="16" fill="#3a4796"/><path d="M28 98a30 26 0 0 1 60 0z" fill="#3a4796"/><circle cx="120" cy="44" r="18" fill="#243071"/><path d="M86 98a34 30 0 0 1 68 0z" fill="#243071"/><circle cx="182" cy="50" r="16" fill="#3a4796"/><path d="M152 98a30 26 0 0 1 60 0z" fill="#3a4796"/></g><g fill="#167a45" stroke="#fff" stroke-width="3"><circle cx="76" cy="70" r="11"/><circle cx="141" cy="68" r="11"/><circle cx="200" cy="70" r="11" fill="#c3c9e6"/></g><path d="M71 70l4 4 7-8M136 68l4 4 7-8" fill="none" stroke="#fff" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"/><rect x="34" y="116" width="172" height="12" rx="6" fill="#e8eaf5"/><rect x="34" y="116" width="116" height="12" rx="6" fill="#e3a81c"/></svg>',
    release: '<svg viewBox="0 0 240 150" role="img" aria-label="Money released to the author"><path d="M30 78V64a20 20 0 0 1 38-8" fill="none" stroke="#243071" stroke-width="8" stroke-linecap="round"/><rect x="20" y="76" width="58" height="46" rx="10" fill="#243071"/><circle cx="49" cy="96" r="6" fill="#e3a81c"/><path d="M92 82h54m0 0l-10-10m10 10l-10 10" fill="none" stroke="#e3a81c" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="112" cy="52" r="12" fill="#e3a81c" stroke="#3b2a00" stroke-width="2"/><text x="112" y="57.500" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="14" fill="#3b2a00">G</text><circle cx="188" cy="54" r="20" fill="#167a45"/><path d="M154 122a34 32 0 0 1 68 0z" fill="#167a45"/><circle cx="212" cy="38" r="12" fill="#fff" stroke="#167a45" stroke-width="3"/><path d="M206.500 38l4 4 7-8" fill="none" stroke="#167a45" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back: '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#f6e6b8"/><path d="M20 20h24M20 44h24M24 20c0 10 16 10 16 24M40 20c0 10-16 10-16 24" fill="none" stroke="#243071" stroke-width="3.600" stroke-linecap="round" stroke-linejoin="round"/><path d="M24 44h16" stroke="#e3a81c" stroke-width="3.600" stroke-linecap="round"/></svg>'
  };

  function art(key) {
    var el = h("span", { class: "g-art" });
    el.innerHTML = ART[key];
    return el;
  }

  // The safety-net note sits under the Open needs list.
  function backNote() {
    var art2 = h("span", { class: "g-back-art" });
    art2.innerHTML = ART.back;
    return h("div", { class: "g-back" }, [
      art2,
      h("p", {}, [h("strong", { text: "Not enough vouches? " }), "After 7 days the donor takes the money back. Nothing is lost."])
    ]);
  }

  function guide() {
    var steps = [
      ["post", "Post a need with proof", "Say what you need and attach a bill, letter or report. Everyone can read it."],
      ["lock", "A donor locks money", "One donor at a time locks GNOT and picks how many vouches must happen."],
      ["vouch", "Verified members vouch", "Only Telegram accounts at least 4 years old can vouch, once per post."],
      ["release", "The money is released", "At the donor's number the funds go to the author." + (V3 ? " Blupool keeps 2% to run the app." : "") + " After two deposits the post closes."]
    ];
    var toggle = h("button", { class: "guide-toggle", type: "button", "aria-expanded": "false", "aria-controls": "guide-body", "aria-label": "Show how Blupool works" }, [chevron()]);
    var sec = h("section", { class: "guide", "aria-labelledby": "guide-h" }, [
      h("div", { class: "guide-head" }, [
        h("div", { class: "guide-title" }, [
          h("h2", { id: "guide-h", text: "How Blupool works" }),
          toggle
        ]),
        h("p", { text: "Four steps from a need to money in the author's hands." })
      ]),
      h("div", { class: "guide-body", id: "guide-body" }, [
        h("ol", { class: "g-steps" }, steps.map(function (st, i) {
          return h("li", { class: "g-card" }, [
            art(st[0]),
            h("span", { class: "g-n", text: String(i + 1) }),
            h("h3", { text: st[1] }),
            h("p", { text: st[2] })
          ]);
        }))
      ])
    ]);
    toggle.addEventListener("click", function () {
      var open = sec.classList.toggle("is-open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", (open ? "Hide" : "Show") + " how Blupool works");
    });
    return sec;
  }

  // A round badge with the first letters of the address, in one of five brand-friendly colours.
  // ---- Author avatar: a soft glowing orb whose colours and shape come from the author's address.
  // The same address always gives the same picture. It sits still and moves while hovered or touched.
  // Ported from the supplied FallbackAvatar component to plain JavaScript.
  function avHashString(str) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return [h1 >>> 0, h2 >>> 0];
  }
  function avMulberry(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function avHue(hash) {
    var bytes = [];
    for (var i = 0; i < 4; i++) { bytes.push((hash[0] >> (i * 8)) & 0xff); bytes.push((hash[1] >> (i * 8)) & 0xff); }
    return bytes.reduce(function (a, b) { return a + b; }, 0) % 360;
  }
  function avOklch(L, C, H) {
    var hr = (H * Math.PI) / 180, a = C * Math.cos(hr), b = C * Math.sin(hr);
    var l_ = L + 0.3963377774 * a + 0.2158037573 * b, m_ = L - 0.1055613458 * a - 0.0638541728 * b, s_ = L - 0.0894841775 * a - 1.291485548 * b;
    var l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    var R = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    var G = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    var B = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    function gamma(v) { return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; }
    function to8(v) { return Math.round(Math.max(0, Math.min(1, gamma(v))) * 255); }
    return [to8(R), to8(G), to8(B)];
  }
  function avUniforms(name) {
    var hash = avHashString(name), rng = avMulberry(hash[0]), hue = avHue(hash);
    var c1 = avOklch(0.8, 0.18, hue), c2 = avOklch(0.45, 0.18, hue), p = [];
    for (var i = 0; i < 8; i++) p.push(rng());
    return { S: hash[0] / 4294967296, H: hue / 360, P: p.slice(0, 4), Q: p.slice(4, 8),
      C1: c1.map(function (v) { return v / 255; }), C2: c2.map(function (v) { return v / 255; }), rgb1: c1, rgb2: c2 };
  }
  var AV_VERT = "attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}";
  var AV_FRAG = "precision mediump float;uniform vec2 R;uniform float S,H;uniform vec4 P,Q;uniform vec3 C1,C2;uniform float T;#define UV (gl_FragCoord.xy/R)\n" +
    "void main(){vec2 uv=UV;vec2 b1=vec2(P.x,P.y);vec2 b2=vec2(P.z,P.w);vec2 b3=vec2(Q.x,Q.y);" +
    "vec2 c1=b1+vec2(sin(T*.7+b1.x*6.)*.08,cos(T*.9+b1.y*6.)*.08);vec2 c2=b2+vec2(sin(T*.6+2.1)*.1,cos(T*.8+1.3)*.07);vec2 c3=b3+vec2(sin(T*.5+4.2)*.07,cos(T*1.1+3.7)*.09);" +
    "float breath=1.+sin(T*1.3)*.06;float d1=(1.-length(uv-c1)*1.5)*breath;float d2=(1.-length(uv-c2)*1.5)*(1.+sin(T*1.7+1.)*.05);float d3=(1.-length(uv-c3)*1.5)*(1.+sin(T*1.1+2.)*.05);" +
    "vec3 col=vec3(0);col=1.-(1.-col)*(1.-C1*max(d1,0.));col=1.-(1.-col)*(1.-C2*max(d2,0.));vec3 c3col=mix(C1,C2,.5+sin(T*.4)*.15);col=1.-(1.-col)*(1.-c3col*max(d3,0.));col=clamp(col,0.,1.);gl_FragColor=vec4(col,1);}";
  var avGL = null, avGLCanvas = null, avProg = null, avBuf = null, avGLFailed = false;
  function avEnsureGL() {
    if (avGL || avGLFailed) return;
    try {
      avGLCanvas = document.createElement("canvas"); avGLCanvas.width = 64; avGLCanvas.height = 64;
      var gl = avGLCanvas.getContext("webgl", { antialias: false, depth: false, preserveDrawingBuffer: true });
      if (!gl) { avGLFailed = true; return; }
      var vs = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vs, AV_VERT); gl.compileShader(vs);
      var fs = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fs, AV_FRAG); gl.compileShader(fs);
      var prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { avGLFailed = true; return; }
      avBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, avBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      avProg = prog; avGL = gl;
    } catch (e) { avGLFailed = true; }
  }
  function avRender(target, u, time) {
    var w = target.width, hgt = target.height, ctx = target.getContext("2d");
    if (!ctx) return;
    avEnsureGL();
    if (!avGL) { // no WebGL: two soft blobs in the same colours
      ctx.clearRect(0, 0, w, hgt); ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, hgt);
      [[u.rgb1, u.P[0], u.P[1]], [u.rgb2, u.P[2], u.P[3]]].forEach(function (b) {
        var cx = (b[1] + Math.sin(time * 0.7) * 0.08) * w, cy = (1 - b[2] + Math.cos(time * 0.9) * 0.08) * hgt;
        var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * 0.7);
        g.addColorStop(0, "rgba(" + b[0].join(",") + ",0.95)"); g.addColorStop(1, "rgba(" + b[0].join(",") + ",0)");
        ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = g; ctx.fillRect(0, 0, w, hgt);
      });
      ctx.globalCompositeOperation = "source-over";
      return;
    }
    if (avGLCanvas.width !== w || avGLCanvas.height !== hgt) { avGLCanvas.width = w; avGLCanvas.height = hgt; }
    var gl = avGL;
    gl.viewport(0, 0, w, hgt); gl.useProgram(avProg); gl.bindBuffer(gl.ARRAY_BUFFER, avBuf);
    var pos = gl.getAttribLocation(avProg, "a"); gl.enableVertexAttribArray(pos); gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    function U(n) { return gl.getUniformLocation(avProg, n); }
    gl.uniform2f(U("R"), w, hgt); gl.uniform1f(U("S"), u.S); gl.uniform1f(U("H"), u.H);
    gl.uniform4fv(U("P"), u.P); gl.uniform4fv(U("Q"), u.Q); gl.uniform3fv(U("C1"), u.C1); gl.uniform3fv(U("C2"), u.C2); gl.uniform1f(U("T"), time);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    ctx.clearRect(0, 0, w, hgt); ctx.drawImage(avGLCanvas, 0, 0);
  }

  function avatar(addr, size) {
    size = size || 44;
    var seed = String(addr || "?");
    var dpr = window.devicePixelRatio || 1;
    var canvas = document.createElement("canvas");
    canvas.width = Math.round(size * dpr); canvas.height = Math.round(size * dpr);
    canvas.className = "av-canvas";
    canvas.style.width = size + "px"; canvas.style.height = size + "px";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "Avatar for " + short(seed));
    if (!canvas.getContext("2d")) return h("span", { class: "av av0", "aria-hidden": "true", text: (seed.replace(/^g1/, "").slice(0, 2) || "?").toUpperCase() });
    var u = avUniforms(seed), t = 0, raf = 0, on = false, start = null, stopTimer = 0;
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    avRender(canvas, u, 0);
    function frame(ts) {
      if (!on) return;
      if (!canvas.isConnected) { on = false; return; }
      if (start === null) start = ts - t * 1000;
      t = (ts - start) / 1000;
      avRender(canvas, u, t);
      raf = requestAnimationFrame(frame);
    }
    function enter() { if (still || on) return; on = true; start = null; raf = requestAnimationFrame(frame); }
    function leave() { on = false; cancelAnimationFrame(raf); avRender(canvas, u, t); }
    canvas.addEventListener("mouseenter", enter);
    canvas.addEventListener("mouseleave", leave);
    // Touch screens have no hover, so a tap moves it for a moment.
    canvas.addEventListener("touchstart", function () { enter(); clearTimeout(stopTimer); stopTimer = setTimeout(leave, 2500); }, { passive: true });
    return canvas;
  }


  async function viewHome(token) {
    var wrap = h("div", {}, [
      h("section", { class: "hero tight" }, [
        h("div", { class: "hero-in" }, [
          h("div", {}, [
            h("h1", { text: "Help lands when people vouch." }),
            h("p", { class: "lead", text: "Someone posts a need with proof. Donors lock funds and choose how many community vouches must happen before the money is released to that person." }),
            h("div", { class: "hero-actions" }, [
              h("a", { class: "btn ochre", href: "#/new", text: "Post a need" }),
              h("a", { class: "btn ghost", href: "#/verify", text: "Become a voucher" })
            ])
          ]),
          heroDemo()
        ])
      ]),
      h("div", { class: "wrap" }, [
        guide(),
        h("section", { class: "section", "aria-labelledby": "open-h" }, [
          h("div", { class: "feed-head" }, [h("h2", { id: "open-h", text: "Open needs" }), h("p", { id: "feed-stats", class: "feed-stats" })]),
          h("div", { id: "feed-slot", class: "muted", text: "Reading the chain…" })
        ]),
        backNote()
      ])
    ]);
    app.textContent = "";
    app.appendChild(wrap);

    var slot = document.getElementById("feed-slot");
    try {
      var data = await read("api/posts");
      if (token !== renderToken) return;
      slot.className = "";
      slot.textContent = "";
      document.getElementById("feed-stats").textContent = plural(data.total, "post", "posts") + " · " + plural(data.eligible, "verified voucher", "verified vouchers");
      if (!data.posts.length) {
        slot.appendChild(h("div", { class: "empty" }, [
          h("p", { text: "No needs have been posted yet. Yours can be the first." }),
          h("a", { class: "btn", href: "#/new", text: "Post the first need" })
        ]));
        return;
      }
      var filter = "all", query = "";
      var list = h("div", {});
      var search = h("input", { id: "q", type: "search", placeholder: "Search needs", autocomplete: "off", "aria-label": "Search needs" });
      var chips = [
        ["all", "All"],
        ["vouch", "Need vouches"],
        ["fund", "Open for deposits"],
        ["closed", "Closed"]
      ];
      var chipRow = h("div", { class: "chips filter-menu", role: "group", "aria-label": "Filter needs", hidden: "" });
      var filterBtn = h("button", { class: "filter-btn", type: "button", "aria-label": "Filter needs", "aria-expanded": "false", "aria-haspopup": "true" });
      filterBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" focusable="false" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg><i class="filter-dot"></i>';
      function setMenu(open) { if (open) chipRow.removeAttribute("hidden"); else chipRow.setAttribute("hidden", ""); filterBtn.setAttribute("aria-expanded", open ? "true" : "false"); }
      filterBtn.addEventListener("click", function (e) { e.stopPropagation(); setMenu(chipRow.hasAttribute("hidden")); });
      document.addEventListener("click", function (e) { if (!chipRow.hasAttribute("hidden") && !chipRow.contains(e.target)) setMenu(false); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape") setMenu(false); });
      function matches(p) {
        if (filter === "vouch" && !(!p.closed && p.live > 0)) return false;
        if (filter === "fund" && !(p.canFund !== false && !p.closed)) return false;
        if (filter === "closed" && !p.closed) return false;
        if (!query) return true;
        var q = query.toLowerCase();
        if (q.charAt(0) === "#") return String(p.id) === q.slice(1);
        return String(p.id) === q || p.title.toLowerCase().indexOf(q) !== -1 || p.author.toLowerCase().indexOf(q) !== -1;
      }
      function drawList() {
        list.textContent = "";
        var shown = data.posts.filter(matches);
        if (!shown.length) {
          list.appendChild(h("div", { class: "empty" }, [h("p", { text: "No needs match. Clear the search or pick another filter." })]));
          return;
        }
        var ul = h("ul", { class: "feed" });
        shown.forEach(function (p) {
          var st = p.closed ? "closed" : p.frozen ? "frozen" : p.live > 0 ? "waiting" : p.released > 0 ? "funded" : "open";
          var label = { closed: "Closed", frozen: "Frozen", waiting: "Deposit waiting", funded: "Open", open: "Open" }[st];
          var pips = h("span", { class: "pips", role: "img", "aria-label": (p.released || 0) + " of 2 deposits released" }, [
            h("i", { class: "pip" + (p.released > 0 ? " on" : "") }), h("i", { class: "pip" + (p.released > 1 ? " on" : "") })
          ]);
          ul.appendChild(h("li", {}, [
            h("a", { class: "need", href: "#/post/" + p.id, "data-state": st }, [
              avatar(p.author, 30),
              h("span", { class: "need-main" }, [
                h("span", { class: "need-top" }, [h("span", { class: "need-id", text: "#" + p.id }), h("span", { class: "need-state", text: label })]),
                h("span", { class: "need-title", text: p.title }),
                h("span", { class: "need-meta", text: short(p.author) + " · " + ago(p.created, data.now) })
              ]),
              h("span", { class: "need-count" }, [h("strong", { text: String(p.vouches) }), h("span", { text: p.vouches === 1 ? "vouch" : "vouches" })]),
              h("span", { class: "need-foot" }, [pips, h("span", { text: (p.released || 0) + " of 2 funded" + (typeof p.goal === "number" && p.goal > 0 ? " · " + gnot(p.raised || 0) + " of " + gnot(p.goal) : "") })])
            ])
          ]));
        });
        list.appendChild(ul);
      }
      function countFor(key) {
        var keep = filter; filter = key; var q = query; query = "";
        var n = data.posts.filter(matches).length;
        filter = keep; query = q;
        return n;
      }
      function drawChips() {
        chipRow.textContent = "";
        filterBtn.classList.toggle("on", filter !== "all");
        chips.forEach(function (c) {
          chipRow.appendChild(h("button", { class: "filter", type: "button", "aria-pressed": filter === c[0] ? "true" : "false",
            onclick: function () { filter = c[0]; drawChips(); drawList(); setMenu(false); } }, [c[1], h("span", { class: "filter-n", text: String(countFor(c[0])) })]));
        });
      }
      search.addEventListener("input", function () { query = search.value.trim(); drawList(); });
      drawChips();
      var mag = h("span", { class: "search-ico", "aria-hidden": "true" });
      mag.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" focusable="false"><circle cx="10.500" cy="10.500" r="6.500" fill="none" stroke="currentColor" stroke-width="2.400"/><path d="M15.500 15.500L21 21" stroke="currentColor" stroke-width="2.400" stroke-linecap="round"/></svg>';
      slot.appendChild(h("div", { class: "finder" }, [h("label", { class: "search", for: "q" }, [mag, search]), h("div", { class: "filter-wrap" }, [filterBtn, chipRow])]));
      slot.appendChild(list);
      drawList();
    } catch (e) {
      if (token !== renderToken) return;
      slot.className = "";
      slot.textContent = "";
      slot.appendChild(errorBlock(e.message, route));
    }
  }

  // The round dropdown arrow shown beside a title. The parent <details> turns it.
  function chevron() { return h("span", { class: "chev", "aria-hidden": "true" }); }

  // A receipt-style strip for deposits that were released. Two pips show how many of the 2 slots are used.
  function priorNote(p, released, live, now) {
    if (!released.length) return null;
    var rows = released.map(function (d) {
      return h("li", { class: "funded-row" }, [
        checkIcon(),
        h("div", {}, [
          h("div", { class: "funded-amount", text: gnot(d.amount) + " released" }),
          h("div", { class: "funded-meta", text: "From " + short(d.donor) + ", at " + plural(d.threshold, "vouch", "vouches") + (feeOf(d) > 0 ? ". The author received " + gnot(d.amount - feeOf(d)) + "." : "") })
        ])
      ]);
    });
    var pips = h("span", { class: "pips", role: "img", "aria-label": released.length + " of 2 deposits released" }, [
      h("i", { class: "pip on" }), h("i", { class: "pip" + (released.length >= 2 ? " on" : "") })
    ]);
    var next = p.closed ? "Both deposits are in. This post is closed."
      : live.length ? "A second deposit is waiting for vouches."
      : "One more deposit can still be made.";
    return h("details", { class: "funded", role: "note" }, [
      h("summary", {}, [h("strong", { text: released.length >= 2 ? "Fully funded" : "Funded once already" }), chevron()]),
      h("div", { class: "funded-body" }, [
        h("div", { class: "funded-count" }, [pips, h("span", { text: released.length + " of 2 deposits released" })]),
        h("ul", { class: "funded-list" }, rows),
        h("p", { class: "funded-next", text: next })
      ])
    ]);
  }

  // What the chain already knows about this author: their other needs and how they ended.
  // It is context for the reader, not a trust score or proof that this post is real.
  async function loadAuthorHistory(p, box) {
    try {
      var feed = await read("api/posts");
      var mine = (feed.posts || []).filter(function (x) { return x.author === p.author; });
      var others = mine.filter(function (x) { return x.id !== p.id; });
      box.textContent = "";
      if (!others.length) {
        box.appendChild(h("p", { text: "This is the first need this author has posted." }));
      } else {
        var shown = others.slice(0, 6);
        var details = await Promise.all(shown.map(function (o) {
          return read("api/post/" + o.id).then(function (r) { return r.post; }).catch(function () { return null; });
        }));
        var releasedCount = 0, releasedUg = 0;
        details.forEach(function (d) {
          if (!d) return;
          d.deposits.forEach(function (x) { if (x.status === "released") { releasedCount++; releasedUg += x.amount; } });
        });
        var closed = others.filter(function (x) { return x.closed; }).length;
        var first = Math.min.apply(null, mine.map(function (x) { return x.created; }));
        var parts = [plural(others.length, "earlier need", "earlier needs") + ", " + closed + " closed."];
        if (details.every(Boolean)) {
          parts.push(releasedCount ? plural(releasedCount, "deposit", "deposits") + " released to this author, " + gnot(releasedUg) + " in total." : "No deposits released to this author yet.");
        }
        parts.push("First posted " + ago(first, feed.now) + ".");
        box.appendChild(h("p", { text: parts.join(" ") }));
        var ul = h("ul", { class: "history-list" });
        shown.forEach(function (o, i) {
          var d = details[i];
          var rel = d ? d.deposits.filter(function (x) { return x.status === "released"; }).length : null;
          ul.appendChild(h("li", {}, [
            h("a", { href: "#/post/" + o.id, text: "#" + o.id + " " + o.title }),
            h("span", { class: "muted", text: " " + (o.closed ? "Closed" : "Open") + (rel === null ? "" : ", " + plural(rel, "deposit", "deposits") + " released") })
          ]));
        });
        box.appendChild(ul);
        if (others.length > shown.length) box.appendChild(h("p", { class: "hint", text: "Showing the latest " + shown.length + " of " + others.length + "." }));
      }
      box.appendChild(h("p", { class: "hint", text: "A clean history is not proof. Check this post's proof yourself." }));
    } catch (e) {
      var wrap = box.closest("details");
      if (wrap) wrap.remove();
    }
  }

  // The proof fingerprint: the SHA-256 the author committed to when posting.
  // A voucher can drop the document they were shown here to compare it.
  function proofSeal(p, isAuthor) {
    var out = h("div", { class: "seal" });
    out.appendChild(h("div", { class: "seal-head" }, [
      h("strong", { text: "Proof fingerprint" }),
      h("span", { class: "chip" + (p.locked ? " ok" : ""), text: p.locked ? "Locked" : "Link still editable" })
    ]));
    out.appendChild(h("code", { class: "seal-hash", text: p.proofHash }));
    var result = h("p", { class: "seal-result", "aria-live": "polite" });
    var pick = h("input", { id: "seal-file", type: "file" });
    pick.addEventListener("change", async function () {
      var f = pick.files && pick.files[0];
      result.className = "seal-result";
      result.textContent = "";
      if (!f) return;
      if (f.size > MAX_PROOF_FILE) { result.className = "seal-result bad"; result.textContent = "That file is over 25 MB."; return; }
      result.textContent = "Checking…";
      try {
        var got = await sha256File(f);
        if (got === p.proofHash) {
          result.className = "seal-result ok";
          result.textContent = "";
          result.appendChild(checkIcon());
          result.appendChild(document.createTextNode(" This file matches the author's fingerprint."));
        } else {
          result.className = "seal-result bad";
          result.textContent = "This file does not match the fingerprint. It is not the document the author committed to.";
        }
      } catch (e) { result.className = "seal-result bad"; result.textContent = (e && e.message) || "Could not read that file."; }
    });
    out.appendChild(h("div", { class: "doc-check" }, [
      h("div", { class: "dc-head" }, [h("strong", { text: "Check the document" }), h("span", { class: "chip warn", text: "Before you vouch or deposit" })]),
      h("ol", { class: "dc-steps" }, [
        h("li", {}, [h("span", { class: "vp-n", text: "1" }), h("span", { text: "Open the proof link and download the file." })]),
        h("li", {}, [h("span", { class: "vp-n", text: "2" }), h("span", {}, ["Choose that file here. ", h("em", { text: "It stays on your device." })])]),
        h("li", {}, [h("span", { class: "vp-n", text: "3" }), h("span", { text: "Go ahead only if it says the file matches." })])
      ]),
      h("label", { class: "dc-pick", for: "seal-file" }, [h("span", { text: "Choose the downloaded file" }), pick]),
      result,
      h("p", { class: "hint", text: "Author? Attach the same file you linked when you post, and keep a copy for vouchers." })
    ]));
    if (isAuthor && !p.locked && !p.closed) out.appendChild(editProofButton(p));
    return out;
  }

  function editProofButton(p) {
    var link = h("input", { id: "proof-link", type: "text", maxlength: "500", autocomplete: "off", value: p.proof });
    var dlg = h("dialog", { class: "sheet", "aria-labelledby": "ep-h" }, [
      h("h2", { id: "ep-h", text: "Edit proof link" }),
      h("p", { text: "You can change the link until the first vouch or deposit. After that it is locked. The fingerprint stays the same." }),
      h("div", { class: "field" }, [h("label", { for: "proof-link", text: "Proof link" }), link]),
      actionButtons("Save link", "UpdateProof", function () {
        var v = link.value.trim();
        if (!v) return { error: "Add a proof link." };
        return { func: "UpdateProof", args: [p.id, v], send: 0 };
      }, 0, function () { if (dlg.close) dlg.close(); route(); }, { noCmd: true, done: "Proof link updated." }),
      h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: function () { dlg.close(); } })
    ]);
    dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
    return h("div", { class: "seal-edit" }, [
      h("button", { class: "btn small ghost", type: "button", text: "Edit proof link", onclick: function () { openSheet(dlg); } }), dlg
    ]);
  }

  // Report button. Two reports freeze the post.
  function reportBar(p, why) {
    var dlg = h("dialog", { class: "sheet", "aria-labelledby": "rp-h" }, [
      h("h2", { id: "rp-h", text: "Report this post" }),
      h("p", { text: "Report it if the proof looks false, does not match the post, or the story seems made up." }),
      h("p", { text: plural(p.flagsNeeded || 2, "report", "reports") + " freeze a post. Nothing on it is released, and donors can take their deposits back." }),
      h("p", { class: "hint", text: "You can report a post once, and a report cannot be taken back." }),
      actionButtons("Report post", "Flag", [p.id], 0, function () { if (dlg.close) dlg.close(); route(); }, { noCmd: true, cls: "danger", done: "Report sent. It can take a few seconds to show up." }),
      h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: function () { dlg.close(); } })
    ]);
    dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
    var btn = h("button", { class: "btn small ghost report-btn", type: "button", onclick: function () { openSheet(dlg); } }, [
      h("span", { class: "flag-ico", "aria-hidden": "true" }), "Report"
    ]);
    if (why) btn.disabled = true;
    var kids = [btn];
    var status = p.flags > 0 ? plural(p.flags, "report", "reports") + " of " + (p.flagsNeeded || 2) + " needed to freeze this post." : "";
    if (status) kids.push(h("span", { class: "report-count", text: status }));
    var wrap = h("div", { class: "report-row" }, kids);
    var box = h("div", {}, [wrap, why ? h("p", { class: "hint report-why", text: why }) : null, dlg]);
    return box;
  }

  // Appeals: the author of a frozen post can ask for a review once; the reviewer decides.
  function appealBlock(p, isAuthor, me) {
    if (typeof p.appeal !== "string") return null; // the connected realm has no appeals
    var kids = [];
    if (p.appeal === "pending") {
      kids.push(h("p", { class: "appeal-line", text: "Appeal sent. A reviewer will decide." }));
      if (p.appealReason) kids.push(h("p", { class: "appeal-quote", text: "“" + p.appealReason + "”" }));
      if (me && p.reviewer && me === p.reviewer) {
        kids.push(h("div", { class: "appeal-actions" }, [
          actionButtons("Uphold appeal", "ResolveAppeal", [p.id, true], 0, route, { cls: "small", done: "Appeal upheld. The post is unfrozen." }),
          actionButtons("Deny appeal", "ResolveAppeal", [p.id, false], 0, route, { cls: "small ghost", done: "Appeal denied." })
        ]));
      }
    } else if (p.appeal === "denied") {
      kids.push(h("p", { class: "appeal-line", text: "Appeal denied. This post stays frozen." }));
    } else if (p.appeal === "none" && isAuthor) {
      var reason = h("textarea", { id: "ap-r", maxlength: "300", rows: "4", "aria-label": "Why this post should be unfrozen", placeholder: "Explain what the reports got wrong. A reviewer will read this." });
      var count = h("span", { class: "np-count", "aria-hidden": "true", text: "0 / 300" });
      reason.addEventListener("input", function () { count.textContent = reason.value.length + " / 300"; });
      var dlg = h("dialog", { class: "sheet", "aria-labelledby": "ap-h" }, [
        h("h2", { id: "ap-h", text: "Appeal this freeze" }),
        h("p", { text: "Tell the reviewer why this post should be unfrozen. You can appeal once." }),
        h("div", { class: "field" }, [reason, h("div", { class: "np-meta" }, [count])]),
        h("p", { class: "hint", text: "If the appeal is upheld, the post opens again and the reports are cleared. The same people cannot report it twice, so it takes two new reports to freeze it again, and that cannot be appealed. Donors can still take their deposits back while you wait." }),
        actionButtons("Send appeal", "Appeal", function () {
          var r = reason.value.trim();
          if (!r) return { error: "Write a reason for the appeal." };
          return { func: "Appeal", args: [p.id, r], send: 0 };
        }, 0, function () { if (dlg.close) dlg.close(); route(); }, { done: "Appeal sent. It can take a few seconds to show up." }),
        h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: function () { dlg.close(); } })
      ]);
      dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
      kids.push(h("button", { class: "btn small appeal-btn", type: "button", text: "Appeal this freeze", onclick: function () { openSheet(dlg); } }));
      kids.push(dlg);
    }
    return kids.length ? h("div", { class: "appeal" }, kids) : null;
  }

  async function viewPost(id, token) {
    app.textContent = "";
    var page = h("div", { class: "page wide" }, [h("p", { class: "muted", text: "Reading the chain…" })]);
    app.appendChild(page);
    var data;
    try {
      data = await read("api/post/" + id);
      if (data.error || !data.post) throw new Error("That post does not exist.");
    } catch (e) {
      if (token !== renderToken) return;
      page.textContent = "";
      page.appendChild(h("a", { class: "back", href: "#/", text: "Back to open needs" }));
      page.appendChild(errorBlock(e.message, route));
      return;
    }
    if (token !== renderToken) return;
    var p = data.post, now = data.now;
    var me = state.address;
    var isAuthor = me && me === p.author;
    var eligible = !!(state.me && state.me.eligible);
    var already = me && p.vouchers.indexOf(me) !== -1;
    var live = p.deposits.filter(function (d) { return d.status === "active" && now <= d.expires; });
    var active = p.deposits.filter(function (d) { return d.status === "active"; });
    var released = p.deposits.filter(function (d) { return d.status === "released"; });

    page.textContent = "";
    var col = h("div", { class: "post-main" });
    var side = h("div", { class: "post-side" });
    page.appendChild(h("a", { class: "back", href: "#/", text: "Back to open needs" }));
    page.appendChild(h("div", { class: "post-grid" }, [col, side]));
    col.appendChild(h("p", { class: "post-id" }, [h("span", { class: "chip", text: "Post #" + p.id })]));
    var prior = priorNote(p, released, live, now);
    col.appendChild(h("h1", { class: "post-title", text: p.title }));
    col.appendChild(h("p", { class: "byline byline-av" }, [avatar(p.author, 30), h("span", { text: "Posted by " + (p.name || short(p.author)) + ", " + ago(p.created, now) + (p.closed ? ". Closed." : "") })]));
    if (p.contact) {
      var cHref = /@/.test(p.contact) ? "mailto:" + p.contact : "tel:" + p.contact.replace(/[^\d+]/g, "");
      col.appendChild(h("p", { class: "contact-line" }, [
        h("span", { text: "Contact: " }), h("a", { href: cHref, text: p.contact })
      ]));
    }
    if (typeof p.goal === "number" && p.goal > 0) {
      var pct = Math.max(0, Math.min(100, Math.round((p.raised || 0) * 100 / p.goal)));
      var left = typeof p.remaining === "number" ? p.remaining : p.goal - (p.raised || 0);
      col.appendChild(h("div", { class: "goal" }, [
        h("div", { class: "goal-top" }, [h("strong", { text: gnot(p.raised || 0) + " of " + gnot(p.goal) }), h("span", { text: pct + "%" })]),
        h("div", { class: "goal-bar", role: "img", "aria-label": pct + " percent of the goal released" }, [h("i", { style: "width:" + pct + "%" })])
      ]));
    }
    if (p.frozen) {
      col.appendChild(h("div", { class: "frozen", role: "alert" }, [
        h("strong", { text: "Frozen after " + plural(p.flags, "report", "reports") }),
        h("p", { text: "Nothing on this post will be released. Donors can take their deposits back now." }),
        appealBlock(p, isAuthor, me)
      ]));
    } else if (p.appeal === "upheld") {
      col.appendChild(h("div", { class: "appeal-ok", role: "status" }, [checkIcon(), h("span", { text: "Appeal upheld: this post was unfrozen after review." })]));
    }
    if (prior) col.appendChild(prior);
    col.appendChild(h("p", { class: "post-body", text: p.body }));

    var proof = h("div", { class: "proof" }, [h("strong", { text: "Proof: " })]);
    if (/^https?:\/\//i.test(p.proof)) {
      proof.appendChild(h("a", { href: p.proof, target: "_blank", rel: "noopener noreferrer", text: p.proof }));
    } else {
      proof.appendChild(document.createTextNode(p.proof));
    }
    col.appendChild(proof);
    if (V3 && p.proofHash) col.appendChild(proofSeal(p, isAuthor));
    var historyBody = h("div", { class: "history-body", "aria-live": "polite" }, [h("p", { class: "muted", text: "Checking this author's history…" })]);
    var history = h("details", { class: "history" }, [
      h("summary", {}, [h("strong", { text: "About this author" }), chevron()]),
      historyBody
    ]);
    col.appendChild(history);
    loadAuthorHistory(p, historyBody);
    col.appendChild(sharePanel(p));
    if (V3 && p.flags !== undefined && !p.closed && !p.frozen) {
      var isDonorHere = p.deposits.some(function (d) { return d.donor === me && d.status !== "reclaimed"; });
      var reportWhy = !me ? "Sign in to report."
        : isAuthor ? "You cannot report your own post."
        : (p.flaggers || []).indexOf(me) !== -1 ? "You have already reported this post."
        : (!eligible && !isDonorHere) ? "Only donors on this post and verified vouchers can report it."
        : "";
      col.appendChild(reportBar(p, reportWhy));
    }

    // One button each for vouching, depositing and closing. Deposit opens a small form.
    var acts = h("div", { class: "post-actions" });
    side.appendChild(acts);

    var reason = "";
    if (p.closed) reason = "This post is closed.";
    else if (p.frozen) reason = "This post is frozen after reports.";
    else if (!me) reason = "Sign in to vouch.";
    else if (isAuthor) reason = "You cannot vouch for your own post.";
    else if (!eligible) reason = "This account is not verified as a voucher yet.";
    else if (already) reason = "You have already vouched for this post.";
    if (!p.closed) {
      acts.appendChild(h("details", { class: "checks" }, [
        h("summary", { text: "Check this before you vouch" }),
        h("ul", {}, [
          h("li", { text: "Open the proof and read it yourself. Do not rely on the headline." }),
          h("li", { text: "Does it name the same person or situation as the post?" }),
          h("li", { text: "Does the amount on the bill, quote or letter match what is asked?" }),
          h("li", { text: "Is it dated recently and from a real source, such as a clinic, school or shop?" }),
          h("li", { text: "Can you check another way, such as a call or a question to the author?" }),
          h("li", { text: "Vouch only if you would tell a friend it is real. A vouch cannot be taken back." })
        ])
      ]));
    }
    var vouchAct = actionButtons("Vouch", "Vouch", [p.id], 0, route, { disabledReason: reason, quiet: reason === "This account is not verified as a voucher yet.", noCmd: true, cls: "wide", done: "Vouch sent. It can take a few seconds to show up." });
    if (!reason) {
      var vbtn = vouchAct.querySelector(".btn");
      var sure = h("input", { id: "sure", type: "checkbox" });
      vbtn.disabled = true;
      sure.addEventListener("change", function () { vbtn.disabled = !sure.checked; });
      acts.appendChild(h("label", { class: "sure", for: "sure" }, [sure, h("span", { text: "I opened the proof and checked it against this post." })]));
    }
    acts.appendChild(vouchAct);
    if (me && !eligible && !isAuthor && !p.closed) acts.appendChild(h("p", { class: "hint" }, [h("a", { href: "#/verify", text: "See how to become a voucher" })]));

    var giveReason = p.closed ? "This post is closed."
      : p.frozen ? "This post is frozen after reports."
      : released.length >= 2 ? "This post has received its 2 deposits."
      : isAuthor ? "You cannot fund your own post."
      : live.length > 0 ? "A deposit is already waiting on this post. Once it is released or expires, the next donor can fund it."
      : !me ? "Sign in to deposit." : "";
    var hasGoal = typeof p.goal === "number" && p.goal > 0;
    var leftUg = hasGoal ? (typeof p.remaining === "number" ? p.remaining : p.goal - (p.raised || 0)) : 0;
    var exactUg = hasGoal && (p.raised || 0) > 0 && leftUg > 0; // second donor gives exactly what is left
    var minUg = exactUg ? leftUg : hasGoal ? Math.min(UG, Math.max(leftUg, 0)) : UG;
    var amt = h("input", { id: "amt", type: "number", min: String(minUg / UG), step: "0.1", value: String(hasGoal ? leftUg / UG : 1), inputmode: "decimal" });
    if (hasGoal) amt.setAttribute("max", String(leftUg / UG));
    var thr = h("input", { id: "thr", type: "number", min: String(p.vouches + 1), max: "100", step: "1", value: String(Math.max(p.vouches + 1, 3)), inputmode: "numeric" });
    var dlg = h("dialog", { class: "sheet", "aria-labelledby": "give-h" });
    dlg.appendChild(h("h2", { id: "give-h", text: "Make a deposit" }));
    dlg.appendChild(h("p", { text: "Your money is locked here. It goes to the author when the post reaches your vouch count within 7 days. If it does not, you can take it back." }));
    dlg.appendChild(h("p", { class: "hint", text: "Open and read the proof before you deposit. The chain cannot check it for you." }));
    var feeNote = h("p", { class: "fee-note", "aria-live": "polite" });
    function drawFee() {
      var ug = Math.round(Number(amt.value) * UG);
      if (!V3 || !isFinite(ug) || ug < minUg || ug <= 0) { feeNote.textContent = V3 ? "Blupool keeps 2% of a released deposit. Nothing is taken if you take it back." : ""; return; }
      var fee = feeOf(ug);
      feeNote.textContent = "When it is released, 2% (" + gnot(fee) + ") goes to run Blupool and the author receives " + gnot(ug - fee) + ". Nothing is taken if you take it back.";
    }
    amt.addEventListener("input", drawFee);
    drawFee();
    dlg.appendChild(h("div", { class: "split" }, [
      h("div", { class: "field" }, [h("label", { for: "amt", text: "Amount in GNOT" }), amt, h("p", { class: "hint", text: (exactUg ? "The first donor gave part of the goal. This post needs exactly " + gnot(leftUg) + " from you. " : hasGoal ? "This post needs " + gnot(leftUg) + ", so you can give up to that. " : "At least 1 GNOT. ") + "You earn 1 point per whole GNOT once it is released." })]),
      h("div", { class: "field" }, [h("label", { for: "thr", text: "Release at this many vouches" }), thr,
        h("p", { class: "hint", text: "Must be above the current " + plural(p.vouches, "vouch", "vouches") + "." })])
    ]));
    if (V3) dlg.appendChild(feeNote);
    dlg.appendChild(actionButtons("Lock funds", "Deposit", function () {
      var a = Number(amt.value), t = parseInt(thr.value, 10);
      var ug = Math.round(a * UG);
      if (exactUg && ug !== leftUg) return { error: "This post needs exactly " + gnot(leftUg) + " from the second donor." };
      if (C.maxGnot && ug > C.maxGnot * UG) return { error: "On mainnet this website limits one deposit to " + C.maxGnot + " GNOT." };
      if (hasGoal && ug > leftUg) return { error: "This post still needs only " + gnot(leftUg) + ". Give that or less." };
      if (!isFinite(a) || ug < minUg || ug <= 0) return { error: "Enter at least " + gnot(minUg) + "." };
      if (!(t > p.vouches)) return { error: "Pick a vouch count above " + p.vouches + "." };
      if (t > 100) return { error: "The highest vouch count allowed is 100." };
      return { func: "Deposit", args: [p.id, t], send: ug };
    }, 0, function () { if (dlg.close) dlg.close(); route(); }, { done: "Deposit sent. It can take a few seconds to show up." }));
    dlg.appendChild(h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: function () { dlg.close(); } }));
    dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
    page.appendChild(dlg);

    var depBtn = h("button", { class: "btn ochre wide", type: "button", text: "Deposit", onclick: function () {
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
    } });
    if (giveReason) depBtn.disabled = true;
    acts.appendChild(h("div", { class: "action" }, [h("div", { class: "action-buttons" }, [depBtn]), giveReason && !/^A deposit is already waiting/.test(giveReason) ? h("p", { class: "form-note", text: giveReason }) : null]));

    if (isAuthor && !p.closed) {
      acts.appendChild(actionButtons("Close post", "ClosePost", [p.id], 0, route, {
        disabledReason: active.length ? "You can close once every deposit has been released or taken back." : "",
        noCmd: true, cls: "wide ghost", done: "Post closed."
      }));
    }

    // Deposits
    var depPanel = h("section", { class: "panel", "aria-labelledby": "dep-h" }, [h("h2", { id: "dep-h", text: "Deposits" })]);
    if (!p.deposits.length) {
      depPanel.appendChild(h("p", { class: "muted", text: "No one has put money on this need yet." }));
      depPanel.appendChild(ladder([], p.vouches, now));
    } else {
      depPanel.appendChild(ladder(p.deposits, p.vouches, now, {
        postId: p.id,
        frozen: !!p.frozen,
        canReclaim: function (d) { return me && me === d.donor; },
        onDone: route
      }));
    }
    side.appendChild(depPanel);
  }

  function viewNew() {
    app.textContent = "";
    var title = h("input", { id: "t", type: "text", maxlength: "120", autocomplete: "off", "aria-label": "Headline", placeholder: "For example: A laptop for my project" });
    var body = h("textarea", { id: "b", maxlength: "2000", rows: "6", "aria-label": "What happened and what you need", placeholder: "Tell people what happened, what you need, and how much." });
    var proof = h("input", { id: "p", type: "text", maxlength: "500", autocomplete: "off", placeholder: "https://…" });
    var nameIn = h("input", { id: "nm", type: "text", maxlength: "80", autocomplete: "name", placeholder: "Your full name" });
    var contactIn = h("input", { id: "ct", type: "text", maxlength: "120", autocomplete: "off", placeholder: "name@email.com or +234 801 234 5678" });
    var goalIn = h("input", { id: "gl", type: "number", min: "1", step: "0.1", inputmode: "decimal", placeholder: "For example 5" });
    var reason = !state.address ? "Sign in to post." : "";
    var docHash = "";
    var docNote = h("p", { class: "hint", "aria-live": "polite", text: "Attach the same file the link opens. It stays on your device, and only its fingerprint is saved." });
    var docFile = h("input", { id: "pd", type: "file" });
    docFile.addEventListener("change", async function () {
      docHash = "";
      var f = docFile.files && docFile.files[0];
      if (!f) return;
      if (f.size > MAX_PROOF_FILE) { docNote.className = "hint bad"; docNote.textContent = "That file is over 25 MB."; return; }
      docNote.className = "hint"; docNote.textContent = "Working out the fingerprint…";
      try { docHash = await sha256File(f); docNote.textContent = "Fingerprint ready: " + docHash.slice(0, 12) + "…" + docHash.slice(-6) + ". Keep this file: vouchers may ask to see it."; }
      catch (e) { docNote.className = "hint bad"; docNote.textContent = (e && e.message) || "Could not read that file."; }
    });
    function counter(input, max) {
      var el = h("span", { class: "np-count", "aria-hidden": "true", text: "0 / " + max });
      input.addEventListener("input", function () { el.textContent = input.value.length + " / " + max; });
      return el;
    }
    function section(n, heading, hint, kids) {
      return h("fieldset", { class: "np-sec" }, [
        h("legend", {}, [h("span", { class: "vp-n", text: String(n) }), h("span", { class: "np-legend", text: heading })]),
        hint ? h("p", { class: "np-hint", text: hint }) : null
      ].concat(kids));
    }

    // A live preview so the author sees what donors and vouchers will see.
    var pvTitle = h("h3", { class: "np-pv-title", text: "Your headline appears here" });
    var pvBody = h("p", { class: "np-pv-body", text: "What you need and why. Donors read this before they lock any money." });
    var pvProof = h("p", { class: "np-pv-proof", text: "No proof link yet" });
    var pvWho = h("p", { class: "np-pv-who" });
    var pv = h("div", { class: "np-pv" }, [
      h("div", { class: "np-pv-top" }, [h("span", { class: "chip", text: "Open for a deposit" }), h("span", { class: "np-pv-by", text: state.address ? "by " + short(state.address) : "by you" })]),
      pvTitle, pvWho, pvBody, pvProof
    ]);
    function drawPreview() {
      pvTitle.textContent = title.value.trim() || "Your headline appears here";
      var bt = body.value.trim();
      pvBody.textContent = bt ? (bt.length > 140 ? bt.slice(0, 140) + "…" : bt) : "What you need and why. Donors read this before they lock any money.";
      pvProof.textContent = proof.value.trim() ? "Proof: " + proof.value.trim() : "No proof link yet";
      if (DETAILS) {
        var g = Number(goalIn.value), parts = [];
        if (nameIn.value.trim()) parts.push(nameIn.value.trim());
        if (contactIn.value.trim()) parts.push(contactIn.value.trim());
        if (isFinite(g) && g > 0) parts.push("needs " + Number(g.toFixed(6)) + " GNOT");
        pvWho.textContent = parts.join(" · ");
        pvWho.style.display = parts.length ? "" : "none";
      } else { pvWho.style.display = "none"; }
    }
    [title, body, proof, nameIn, contactIn, goalIn].forEach(function (el) { el.addEventListener("input", drawPreview); });
    drawPreview();

    function linkHelp() {
      return h("details", { class: "link-help" }, [
        h("summary", {}, [h("strong", { text: "How to turn a document into a link" }), chevron()]),
        h("ul", {}, [
          h("li", {}, [h("b", { text: "Google Drive: " }), "upload the file, choose Share, set \"Anyone with the link\", copy the link."]),
          h("li", {}, [h("b", { text: "Dropbox: " }), "upload the file, choose Share, then Create link."]),
          h("li", {}, [h("b", { text: "GitHub: " }), "add the file to a public repository and copy the file's link."]),
          h("li", {}, [h("b", { text: "IPFS (Pinata): " }), "upload the file and copy its gateway link."])
        ]),
        h("p", { class: "hint", text: "Open the link in a private window first to make sure anyone can see it." })
      ]);
    }

    var plusSeal = h("span", { class: "vp-seal", "aria-hidden": "true" });
    plusSeal.innerHTML = '<svg viewBox="0 0 48 48" width="34" height="34" focusable="false"><rect x="9" y="6" width="30" height="36" rx="6" fill="#e3a81c"/><path d="M24 15v18M15 24h18" stroke="#3b2a00" stroke-width="3.600" stroke-linecap="round" fill="none"/></svg>';

    var publish = actionButtons("Publish need", "CreatePost", function () {
      var t = title.value.trim(), b = body.value.trim(), pr = proof.value.trim();
      if (!t) return { error: "Add a headline." };
      if (!b) return { error: "Describe what you need." };
      if (!pr) return { error: "Add proof. Posts without it are not accepted." };
      var badField = [[title, "headline"], [body, "story"], [nameIn, "name"], [contactIn, "contact"]].filter(function (f) { return f[0].isConnected && hasWalletAddress(f[0].value); })[0];
      if (badField) return { error: "Remove the wallet address from the " + badField[1] + ". Wallet addresses are not allowed in a post." };
      var extra = [];
      if (DETAILS) {
        var nm = nameIn.value.trim(), ct = contactIn.value.trim(), gl = Number(goalIn.value), gu = Math.round(gl * UG);
        if (!nm) return { error: "Add your name so vouchers and donors know who you are." };
        if (!okContact(ct)) return { error: "Add an email address or a phone number that people can use to reach you." };
        if (!isFinite(gl) || gu < UG) return { error: "Say how much GNOT you need. The least is 1 GNOT." };
        if (gu > 1000000 * UG) return { error: "The most you can ask for is 1,000,000 GNOT." };
        if (C.maxGnot && gu > C.maxGnot * UG) return { error: "On mainnet this website limits a goal to " + C.maxGnot + " GNOT." };
        extra = [nm, ct, gu];
      }
      if (V3) {
        if (!docHash) return { error: "Attach the proof document. Its fingerprint is saved so it cannot be swapped later." };
        return { func: "CreatePost", args: [t, b, pr, docHash].concat(extra), send: 0 };
      }
      return { func: "CreatePost", args: [t, b, pr], send: 0 };
    }, 0, function () { location.hash = "#/"; }, { disabledReason: reason });

    var proofKids = [
      h("div", { class: "field" }, [h("label", { for: "p", text: V3 ? "Proof link" : "Link or hash" }), proof,
        
        linkHelp()])
    ];
    if (V3) proofKids.push(h("div", { class: "field" }, [h("label", { for: "pd", text: "Proof document" }), docFile, docNote]));

    var next = [
      "Your post goes live under Open needs.",
      "A donor locks GNOT and picks how many vouches release it.",
      "Verified vouchers check your proof and vouch.",
      V3 ? "At the vouch count the money is paid to you, less Blupool's 2%." : "At the vouch count the money is paid to you."
    ];
    if (DETAILS) next.splice(1, 0, "Donors can give up to your goal. A smaller first deposit leaves the rest for the second donor.");

    // Flag a Gno wallet address typed into a text box as soon as it appears.
    Promise.resolve().then(function () {
      [title, body, nameIn, contactIn].forEach(function (el) {
        if (!el.parentNode) return;
        var warn = h("p", { class: "form-note bad addr-warn", role: "alert", hidden: "", text: "This looks like a wallet address. Remove it. Wallet addresses are not allowed in a post." });
        el.parentNode.insertBefore(warn, el.nextSibling);
        function check() {
          var bad = hasWalletAddress(el.value);
          if (bad) { warn.removeAttribute("hidden"); el.setAttribute("aria-invalid", "true"); } else { warn.setAttribute("hidden", ""); el.removeAttribute("aria-invalid"); }
        }
        el.addEventListener("input", check);
        el.addEventListener("paste", function () { setTimeout(check, 0); });
        check();
      });
    });

    app.appendChild(h("div", { class: "vp-page" }, [
      h("header", { class: "vp-head" }, [h("div", { class: "vp-head-in" }, [
        plusSeal,
        h("div", {}, [h("h1", { text: "Post a need" }), h("p", { text: "Say what you need, why, and show proof. Donors and vouchers will read this before they act." })])
      ])]),
      h("div", { class: "vp-body" }, [
        h("section", { class: "vp-main np-form" }, [
          section(1, "The headline", "", [
            h("div", { class: "field" }, [title, h("div", { class: "np-meta" }, [counter(title, 120)])])
          ]),
          DETAILS ? section(2, "About you", "", [
            h("div", { class: "field" }, [h("label", { for: "nm", text: "Your name" }), nameIn]),
            h("div", { class: "field" }, [h("label", { for: "ct", text: "Email or phone number" }), contactIn,
              h("p", { class: "hint", text: "Use a contact you are happy for anyone to see." })])
          ]) : null,
          section(DETAILS ? 3 : 2, "Your story", "What happened and what you need.", [
            h("div", { class: "field" }, [body, h("div", { class: "np-meta" }, [counter(body, 2000)])]),
            DETAILS ? h("div", { class: "field" }, [h("label", { for: "gl", text: "How much GNOT do you need?" }), goalIn,
              ]) : null
          ]),
          section(DETAILS ? 4 : 3, "Your proof", "", proofKids),
          h("p", { class: "hint", text: "You can have one open post at a time." }),
          publish
        ]),
        h("aside", { class: "vp-side" }, [
          h("div", { class: "vp-card np-preview" }, [h("div", { class: "vp-card-head" }, [h("h2", { text: "Preview" })]), pv]),
          h("div", { class: "vp-card np-next" }, [h("h2", { text: "What happens next" }),
            h("ul", {}, next.map(function (t) { return h("li", { text: t }); }))])
        ])
      ])
    ]));
  }

  function viewAccount() {
    app.textContent = "";
    var page = h("div", { class: "page" }, [h("h1", { text: "Your account" })]);
    app.appendChild(page);

    function fail(el, e) { el.className = "form-note bad"; el.textContent = (e && e.message) || "That did not work."; }

    if (!state.address) {
      loadLib().catch(function () {}); // start downloading the signing code now
      var note = h("p", { class: "form-note", "aria-live": "polite" });
      page.appendChild(h("p", { class: "lead", text: "You need an account to post, give or vouch. Making one here takes a few seconds and needs no extension." }));
      var make = h("button", { class: "btn", type: "button", text: "Create an account here" });
      make.addEventListener("click", async function () {
        make.disabled = true; note.className = "form-note"; note.textContent = "Making your key. This can take a few seconds…";
        try { await createLocal(); drawWallet(); refreshBalance(); viewAccount(); }
        catch (e) { fail(note, e); make.disabled = false; }
      });
      page.appendChild(h("section", { class: "panel" }, [
        h("h2", { text: "New here" }),
        h("p", { text: "The site makes a key on this device. Its 24-word phrase stays in this browser. Anyone with the phrase controls the account, so keep only small amounts in it." + (C.real ? " On mainnet this is real GNOT." : "") + "" }),
        make, note
      ]));

      var phrase = h("textarea", { id: "ph", rows: "3", autocomplete: "off", spellcheck: "false" });
      var rnote = h("p", { class: "form-note", "aria-live": "polite" });
      var rbtn = h("button", { class: "btn", type: "button", text: "Restore account" });
      rbtn.addEventListener("click", async function () {
        rbtn.disabled = true; rnote.className = "form-note"; rnote.textContent = "Working on it. This can take 10 to 20 seconds on a phone. Please wait…";
        try { await restoreLocal(phrase.value); phrase.value = ""; drawWallet(); refreshBalance(); viewAccount(); }
        catch (e) { fail(rnote, e); rbtn.disabled = false; }
      });
      page.appendChild(h("section", { class: "panel" }, [
        h("h2", { text: "Already have a phrase" }),
        h("div", { class: "field" }, [h("label", { for: "ph", text: "Your 24 words" }), phrase, h("p", { class: "hint", text: "Stays in this browser. Nothing is sent anywhere." })]),
        rbtn, rnote
      ]));

      if (adenaReady()) {
        page.appendChild(h("section", { class: "panel" }, [
          h("h2", { text: "Use the Adena wallet" }),
          h("p", { text: "Adena was found in this browser. It keeps the key and asks you to confirm each action." }),
          h("button", { class: "btn", type: "button", text: "Connect Adena", onclick: async function () { await connectAdena(); if (state.address) viewAccount(); } })
        ]));
      }
      return;
    }

    page.appendChild(h("p", { class: "lead", text: state.mode === "local" ? "Your key lives in this browser." : "Signed in with the Adena wallet." }));

    // ---- balance card with the three money actions
    var SEND_FEE_UG = 1000000, SEND_GAS = 20000000;
    var ICON = {
      deposit: '<path d="M12 4v11M7.500 10.500L12 15l4.500-4.500M5 19h14"/>',
      send: '<path d="M5 12h13M13 6.500L18.500 12 13 17.500"/>',
      withdraw: '<path d="M12 15V4M7.500 8.500L12 4l4.500 4.500M5 19h14"/>'
    };
    function icon(name) {
      var s = h("span", { class: "acct-ico", "aria-hidden": "true" });
      s.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICON[name] + "</svg>";
      return s;
    }
    var balNum = h("strong", { class: "acct-bal-n" });
    function paintBalance() {
      var b = state.balance;
      balNum.textContent = state.mode !== "local" ? "Adena" : state.locked ? "Locked" : (b === null || b === undefined) ? "…" : String(Number((b / UG).toFixed(6)));
    }
    paintBalance();
    var refreshBtn = h("button", { class: "acct-refresh", type: "button", "aria-label": "Refresh balance", title: "Refresh balance" });
    refreshBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.400-5.700M20 4v5h-5"/></svg>';
    refreshBtn.addEventListener("click", async function () { refreshBtn.classList.add("spin"); await refreshBalance(); paintBalance(); refreshBtn.classList.remove("spin"); });
    if (state.mode === "local" && !state.locked && (state.balance === null || state.balance === undefined)) { refreshBalance().then(paintBalance); }

    function pwFields(first) {
      var pw = h("input", { type: "password", autocomplete: first ? "new-password" : "current-password", placeholder: first ? "Choose a password (8+ characters)" : "Your password", "aria-label": "Password" });
      var pw2 = first ? h("input", { type: "password", autocomplete: "new-password", placeholder: "Type it again", "aria-label": "Repeat password" }) : null;
      var note = h("p", { class: "form-note", "aria-live": "polite" });
      function problem() {
        if (first && pw.value.length < 8) return "Use at least 8 characters.";
        if (first && pw.value !== pw2.value) return "The two passwords do not match.";
        if (!first && !pw.value) return "Type your password.";
        return "";
      }
      return { pw: pw, pw2: pw2, note: note, problem: problem };
    }
    function unlockCard() {
      var f = pwFields(false);
      var go = h("button", { class: "btn", type: "button", text: "Unlock" });
      async function run() {
        var p = f.problem(); if (p) { f.note.className = "form-note bad"; f.note.textContent = p; return; }
        go.disabled = true; f.note.className = "form-note"; f.note.textContent = "Unlocking…";
        try { await unlockWith(f.pw.value); drawWallet(); refreshMe().then(drawWallet); await refreshBalance(); viewAccount(); }
        catch (e) { f.note.className = "form-note bad"; f.note.textContent = (e && e.message) || "Could not unlock."; go.disabled = false; }
      }
      go.addEventListener("click", run);
      f.pw.addEventListener("keydown", function (e) { if (e.key === "Enter") run(); });
      return h("section", { class: "acct-card acct-lock" }, [
        h("h2", { text: "Unlock your account" }),
        h("p", { class: "muted", text: "Your key is locked with your password. Type it to send, give or vouch. You can still look around and deposit while it is locked." }),
        f.pw, go, f.note,
        h("button", { class: "acct-link", type: "button", text: "Forgot the password? Remove the key and restore it with your 24 words.", onclick: function () {
          if (confirm("This deletes the locked key from this browser. You can then restore the account with your 24 words. Without them the account is lost. Continue?")) forgetKey();
        } })
      ]);
    }
    function protectCard() {
      var f = pwFields(true);
      var go = h("button", { class: "btn", type: "button", text: "Protect with password" });
      async function run() {
        var p = f.problem(); if (p) { f.note.className = "form-note bad"; f.note.textContent = p; return; }
        go.disabled = true; f.note.className = "form-note"; f.note.textContent = "Locking your key…";
        try { await protectWith(f.pw.value); await unlockWith(f.pw.value); toast("Your key is now protected."); viewAccount(); }
        catch (e) { f.note.className = "form-note bad"; f.note.textContent = (e && e.message) || "Could not protect the key."; go.disabled = false; }
      }
      go.addEventListener("click", run);
      return h("section", { class: "acct-card acct-protect" }, [
        h("h2", { text: "Protect your key with a password" }),
        h("p", { class: "muted", text: "Right now anyone who opens this browser can use your account. Choose a password and the key is stored encrypted. You will type it once each time you open the site. It cannot be reset: if you forget it, restore the account with your 24 words." }),
        f.pw, f.pw2, go, f.note
      ]);
    }

    var sheet = h("div", { class: "acct-sheet", "aria-live": "polite" });
    var tabs = {}, openTab = "";
    function openSheet(name) {
      openTab = openTab === name ? "" : name;
      Object.keys(tabs).forEach(function (k) { tabs[k].setAttribute("aria-expanded", k === openTab ? "true" : "false"); });
      sheet.textContent = "";
      if (!openTab) return;
      if (state.locked && openTab !== "deposit") { sheet.appendChild(h("section", { class: "acct-card" }, [h("p", { class: "muted", text: "Unlock your account first. Type your password in the card below." })])); return; }
      sheet.appendChild({ deposit: depositPanel, send: function () { return sendPanel(false); }, withdraw: function () { return sendPanel(true); } }[openTab]());
    }
    function actionBtn(name, label) {
      var b = h("button", { class: "acct-act", type: "button", "aria-expanded": "false", onclick: function () { openSheet(name); } }, [icon(name), h("span", { text: label })]);
      tabs[name] = b;
      return b;
    }

    function depositPanel() {
      var kids = [
        h("h2", { text: "Deposit GNOT" }),
        h("p", { class: "muted", text: C.real ? "Send GNOT to this address from an exchange or another wallet. Use the Gno.land network (gnoland-1) only. Anything sent on another network is lost." : "Get free test GNOT from the faucet, or send some from another test account." }),
        h("p", { class: "acct-addr", text: state.address }),
        h("div", { class: "acct-row" }, [
          h("button", { class: "btn small", type: "button", text: "Copy address", onclick: function () { copy(state.address, "Address copied."); } }),
          C.real ? null : h("a", { class: "btn small ghost", href: C.faucetUrl || "https://faucet.gno.land", target: "_blank", rel: "noopener noreferrer", text: "Open the faucet" })
        ])
      ];
      return h("section", { class: "acct-card" }, kids);
    }

    function sendPanel(isWithdraw) {
      var to = h("input", { id: "sd-to", type: "text", autocomplete: "off", spellcheck: "false", placeholder: "g1…" });
      var amt = h("input", { id: "sd-amt", type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "0.0" });
      var note = h("p", { class: "form-note", "aria-live": "polite" });
      var sure = isWithdraw ? h("input", { id: "sd-ok", type: "checkbox" }) : null;
      var go = h("button", { class: "btn", type: "button", text: isWithdraw ? "Withdraw" : "Send GNOT" });
      var maxUg = (state.balance === null || state.balance === undefined) ? null : Math.max(0, state.balance - SEND_FEE_UG);
      var maxBtn = (state.mode === "local" && maxUg !== null) ? h("button", { class: "acct-max", type: "button", text: "Max", onclick: function () { amt.value = String(Number((maxUg / UG).toFixed(6))); } }) : null;
      go.addEventListener("click", async function () {
        note.className = "form-note";
        var addr = to.value.trim(), a = amt.value.trim().replace(",", ".");
        if (!/^g1[a-z0-9]{38}$/.test(addr)) { note.className = "form-note bad"; note.textContent = "Enter a full Gno.land address that starts with g1."; return; }
        if (addr === state.address) { note.className = "form-note bad"; note.textContent = "That is your own address."; return; }
        if (!/^\d+(\.\d{1,6})?$/.test(a) || Number(a) <= 0) { note.className = "form-note bad"; note.textContent = "Enter an amount in GNOT, up to 6 decimals."; return; }
        var ug = Math.round(Number(a) * UG);
        if (state.mode === "local" && state.balance !== null && state.balance !== undefined && ug + SEND_FEE_UG > state.balance) {
          note.className = "form-note bad"; note.textContent = "Not enough GNOT. You need the amount plus a " + gnot(SEND_FEE_UG) + " network fee."; return;
        }
        if (sure && !sure.checked) { note.className = "form-note bad"; note.textContent = "Tick the box to confirm the address is right."; return; }
        if (C.real && !confirm((isWithdraw ? "Withdraw " : "Send ") + gnot(ug) + " of REAL GNOT to\n" + addr + "\n\nThis cannot be undone.")) return;
        go.disabled = true; note.textContent = "Sending to the chain…";
        try {
          if (state.mode === "local") {
            if (!localWallet) throw new Error(state.locked ? "Your account is locked. Unlock it first." : "Your key is not loaded. Reload the page.");
            await ensureProvider();
            var res = await localWallet.transferFunds(addr, new Map([["ugnot", ug]]), lib.TransactionEndpoint.BROADCAST_TX_COMMIT,
              { gas_wanted: BigInt(SEND_GAS), gas_fee: SEND_FEE_UG + "ugnot" });
            var bad = (res.check_tx && res.check_tx.ResponseBase && res.check_tx.ResponseBase.Error) ||
                      (res.deliver_tx && res.deliver_tx.ResponseBase && res.deliver_tx.ResponseBase.Error);
            if (bad) {
              var log = (res.deliver_tx && res.deliver_tx.ResponseBase && res.deliver_tx.ResponseBase.Log) ||
                        (res.check_tx && res.check_tx.ResponseBase && res.check_tx.ResponseBase.Log) || "";
              throw new Error(cleanLog(log) || "The chain rejected the transfer.");
            }
          } else {
            if (!adenaReady()) throw new Error("No wallet found.");
            var out = await window.adena.DoContract({ messages: [{ type: "/bank.MsgSend", value: { from_address: state.address, to_address: addr, amount: ug + "ugnot" } }], gasFee: SEND_FEE_UG, gasWanted: SEND_GAS });
            if (out && out.status && out.status !== "success") throw new Error(out.message || "The wallet reported that the transfer failed.");
          }
          toast((isWithdraw ? "Withdrew " : "Sent ") + gnot(ug) + " to " + short(addr) + ".");
          await refreshBalance();
          viewAccount();
        } catch (e) {
          note.className = "form-note bad"; note.textContent = (e && e.message) || "That did not work."; go.disabled = false;
        }
      });
      return h("section", { class: "acct-card" }, [
        h("h2", { text: isWithdraw ? "Withdraw to an exchange or wallet" : "Send GNOT" }),
        h("p", { class: "muted", text: isWithdraw
          ? "Move GNOT out of Blupool to your own exchange or wallet. Check that it accepts GNOT on Gno.land (" + C.chainId + "). A wrong address cannot be recovered."
          : "Send GNOT to another Gno.land address. Blupool adds nothing; the only cost is the network fee." }),
        h("div", { class: "field" }, [h("label", { for: "sd-to", text: isWithdraw ? "Withdraw to address" : "Send to address" }), to]),
        h("div", { class: "field" }, [h("label", { for: "sd-amt", text: "Amount in GNOT" }), h("div", { class: "acct-amt" }, [amt, maxBtn]),
          h("p", { class: "hint", text: "Network fee: " + gnot(SEND_FEE_UG) + " on top of the amount." })]),
        sure ? h("label", { class: "acct-check", for: "sd-ok" }, [sure, h("span", { text: "I checked the address and the network." })]) : null,
        go, note
      ]);
    }

    page.appendChild(h("section", { class: "acct-hero" }, [
      h("div", { class: "acct-hero-top" }, [
        h("span", { class: "acct-net", text: C.real ? "Mainnet · real GNOT" : "Testnet · free test GNOT" }),
        refreshBtn
      ]),
      h("p", { class: "acct-bal" }, [balNum, state.mode === "local" && !state.locked ? h("span", { text: " GNOT" }) : null]),
      h("button", { class: "acct-addr-pill", type: "button", title: "Copy address", onclick: function () { copy(state.address, "Address copied."); } }, [state.address.slice(0, 9) + "…" + state.address.slice(-6), h("span", { text: "Copy" })]),
      h("div", { class: "acct-acts" }, [actionBtn("deposit", "Deposit"), actionBtn("send", "Send"), actionBtn("withdraw", "Withdraw")])
    ]));
    page.appendChild(sheet);
    if (state.locked) page.appendChild(unlockCard());

    // ---- points
    var pts = state.me ? state.me.points : null;
    if (pts === null && !state.meRetried) { state.meRetried = true; refreshMe().then(function () { state.meRetried = false; if (state.me && location.hash === "#/account") { drawWallet(); viewAccount(); } }); }
    page.appendChild(h("section", { class: "acct-card points-panel", id: "points" }, [
      h("div", { class: "acct-pts" }, [
        h("p", { class: "points-n" }, [h("strong", { text: pts === null || pts === undefined ? "?" : String(pts) }), h("span", { text: pts === 1 ? " point" : " points" })]),
        state.me ? h("span", { class: "acct-badge" + (state.me.eligible ? " on" : ""), text: state.me.eligible ? "Verified voucher" : "Not verified yet" }) : null
      ]),
      h("p", { class: "muted", text: pts === null || pts === undefined ? "Could not read your points from the chain. Reload to try again." : "You earn 1 point for every whole GNOT of your deposits that is released to an author." })
    ]));

    if (state.mode === "local" && !state.locked && !isProtected()) page.appendChild(protectCard());

    if (state.mode === "local") {
      if (state.fresh) {
        page.appendChild(h("section", { class: "acct-card" }, [
          h("h2", { text: "Save your phrase now" }),
          h("p", { text: "These 24 words are the only way to get this account back on another device or after clearing your browser. Write them down and keep them private." }),
          h("p", { class: "phrase", text: state.fresh }),
          h("button", { class: "btn small ghost", type: "button", text: "Copy phrase", onclick: function () { copy(state.fresh, "Phrase copied. Paste it somewhere safe."); } }),
          h("button", { class: "btn small ghost", type: "button", text: "I saved it", onclick: function () { state.fresh = ""; viewAccount(); } })
        ]));
      }
      function phraseBox() {
        var box = h("div", { class: "acct-phrase" });
        var timer = null;
        function lock() { clearTimeout(timer); box.textContent = ""; box.appendChild(h("button", { class: "btn small ghost", type: "button", text: "Show my phrase", onclick: ask })); }
        function ask() {
          var first = !isProtected();
          var f = pwFields(first);
          var ok = h("button", { class: "btn small", type: "button", text: first ? "Protect and show" : "Show phrase" });
          async function go() {
            var p = f.problem(); if (p) { f.note.className = "form-note bad"; f.note.textContent = p; return; }
            ok.disabled = true; f.note.className = "form-note"; f.note.textContent = "Checking…";
            try {
              var phrase;
              if (first) { phrase = stored(KEY_STORE); await protectWith(f.pw.value); unlockedPhrase = phrase; viewAccountKeep = true; }
              else { try { phrase = await decryptPhrase(f.pw.value); } catch (e) { throw new Error("Wrong password."); } }
              reveal(phrase);
            } catch (e) { f.note.className = "form-note bad"; f.note.textContent = (e && e.message) || "Could not check the password."; ok.disabled = false; }
          }
          ok.addEventListener("click", go);
          [f.pw, f.pw2].forEach(function (el) { if (el) el.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); }); });
          box.textContent = "";
          box.appendChild(h("div", { class: "acct-pw" }, [
            h("p", { class: "muted", text: first ? "Choose a password. Your key will be stored encrypted and you will type the password to show the phrase or to sign in. We cannot reset it." : "Type your password to show the phrase." }),
            f.pw, f.pw2, h("div", { class: "acct-row" }, [ok, h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: lock })]), f.note
          ]));
          f.pw.focus();
        }
        function reveal(phrase) {
          box.textContent = "";
          box.appendChild(h("p", { class: "phrase", text: phrase || "No phrase found." }));
          box.appendChild(h("button", { class: "btn small ghost", type: "button", text: "Hide my phrase", onclick: function () { lock(); if (viewAccountKeep) { viewAccountKeep = false; viewAccount(); } } }));
          timer = setTimeout(function () { lock(); if (viewAccountKeep) { viewAccountKeep = false; if (location.hash === "#/account") viewAccount(); } }, 30000);
        }
        lock();
        return box;
      }
      var det = h("details", { class: "acct-card acct-more" }, [
        h("summary", { text: "Backup and removal" }),
        h("div", { class: "acct-more-in" }, [
          phraseBox(),
          isProtected() && !state.locked ? h("button", { class: "btn small ghost", type: "button", text: "Lock now", onclick: function () { lockNow(); drawWallet(); viewAccount(); } }) : null,
          h("button", { class: "btn small ghost acct-remove", type: "button", text: "Remove this key from this device", onclick: function () {
            if (confirm("This deletes the key from this browser. Without your 24 words you cannot get the account back. Continue?")) forgetKey();
          } })
        ])
      ]);
      page.appendChild(det);
    } else {
      page.appendChild(h("p", {}, [h("button", { class: "btn small ghost", type: "button", text: "Sign out", onclick: signOut })]));
    }
  }

  function inTelegram() {
    var w = window.Telegram && window.Telegram.WebApp;
    return !!(w && w.initData);
  }

  async function verifyWithTelegram(btn, note) {
    var w = window.Telegram.WebApp;
    btn.disabled = true; note.className = "form-note"; note.textContent = "Checking with Telegram…";
    try {
      var res = await fetch(C.verifyPath || "/api/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: w.initData, address: state.address, net: NET })
      });
      var out = await res.json().catch(function () { return {}; });
      if (out.verified) {
        note.textContent = "You are verified. You can vouch now." + (out.funded ? " A little GNOT was added for fees." : "");
        await new Promise(function (r) { setTimeout(r, 2500); });
        await refreshMe(); refreshBalance(); viewVerify();
        return;
      }
      note.className = "form-note bad";
      note.textContent = (out.message || out.error || "Verification did not go through.") + (out.detail ? " [" + out.detail + "]" : "");
      btn.disabled = false;
    } catch (e) {
      note.className = "form-note bad";
      note.textContent = "Could not reach the verifier. Try again in a moment.";
      btn.disabled = false;
    }
  }

  var BOT_URL = C.verifierUrl || "https://t.me/Vouchpool_bot";

  function shieldSeal() {
    var el = h("span", { class: "vp-seal", "aria-hidden": "true" });
    el.innerHTML = '<svg viewBox="0 0 48 48" width="34" height="34" focusable="false"><path d="M24 4l16 6v12c0 10-6.6 18.4-16 22C14.6 40.400 8 32 8 22V10z" fill="#e3a81c"/><path d="M16.500 24.500l5.200 5.200 10-11" fill="none" stroke="#3b2a00" stroke-width="3.400" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return el;
  }

  async function viewVerify() {
    app.textContent = "";
    var status = h("p", { class: "vp-state", text: state.address ? "Checking your status…" : "Sign in to see your status." });
    var chip = h("span", { class: "chip", text: "Not verified" });
    var steps = [
      [["Open Blupool from our Telegram bot ", h("a", { href: BOT_URL, target: "_blank", rel: "noopener noreferrer", text: "@Vouchpool_bot" })], "Verification only works inside Telegram."],
      ["Sign in or create your account", "Use the same account you will vouch with."],
      ["Tap Verify with Telegram", "A small server function checks Telegram's signed login."],
      ["Your status turns verified", "The chain marks your address as eligible to vouch."]
    ];
    var track = h("ol", { class: "vp-steps" }, steps.map(function (st, i) {
      return h("li", {}, [
        h("span", { class: "vp-n", text: String(i + 1) }),
        h("div", {}, [h("strong", {}, Array.isArray(st[0]) ? st[0] : [st[0]]), h("span", { text: st[1] })])
      ]);
    }));
    var note = h("details", { class: "vp-note" }, [
      h("summary", {}, [h("strong", { text: "Note" }), chevron()]),
      h("p", { text: "Telegram does not publish account creation dates, so the age check is an estimate based on your account number. The chain stores only a scrambled code of your Telegram ID, never your name or number." })
    ]);
    var card = h("div", { class: "vp-card" }, [
      h("div", { class: "vp-card-head" }, [h("h2", { text: "Your status" }), chip]),
      status
    ]);
    var page = h("div", { class: "vp-page" }, [
      h("header", { class: "vp-head" }, [
        h("div", { class: "vp-head-in" }, [
          shieldSeal(),
          h("div", {}, [
            h("h1", { text: "Become a voucher" }),
            h("p", { text: "Only verified members can vouch. This keeps fake posts from vouching for themselves." })
          ])
        ])
      ]),
      h("div", { class: "vp-body" }, [
        h("section", { class: "vp-main" }, [
          h("ul", { class: "vp-facts" }, [
            h("li", {}, [h("strong", { text: "4+ years" }), h("span", { text: "Your Telegram account must be at least 4 years old." })]),
            h("li", {}, [h("strong", { text: "1 to 1" }), h("span", { text: "One Telegram account verifies one address, so nobody vouches twice with spare accounts." })])
          ]),
          h("h2", { class: "vp-sub", text: "How to verify" }),
          track,
          note
        ]),
        h("aside", { class: "vp-side" }, [card])
      ])
    ]);
    app.appendChild(page);
    var panel = card;

    function setChip(kind, text) { chip.className = "chip" + (kind ? " " + kind : ""); chip.textContent = text; }

    if (!state.address) {
      panel.appendChild(h("p", {}, [h("a", { class: "btn wide", href: "#/account", text: "Sign in or create an account" })]));
      return;
    }
    panel.appendChild(h("p", { class: "vp-addr", text: state.address }));
    await refreshMe();
    drawWallet();
    var verified = !!(state.me && state.me.eligible);
    status.textContent = state.me ? (verified ? "Verified. You can vouch." : "Not verified yet.") : "Could not read your status from the chain.";
    if (verified) { setChip("ok", "Verified"); card.classList.add("is-ok"); return; }
    if (!state.me) setChip("warn", "Unknown");

    if (inTelegram()) {
      var msg = h("p", { class: "form-note", "aria-live": "polite" });
      var btn = h("button", { class: "btn wide", type: "button", text: "Verify with Telegram" });
      btn.addEventListener("click", function () { verifyWithTelegram(btn, msg); });
      panel.appendChild(h("div", { class: "action" }, [btn, msg]));
    } else if (C.verifierUrl) {
      panel.appendChild(h("p", { class: "hint", text: "Verification happens inside Telegram. Open the bot, then come back to this page from there." }));
      panel.appendChild(h("p", {}, [h("a", { class: "btn wide", href: C.verifierUrl, target: "_blank", rel: "noopener noreferrer", text: "Open the bot in Telegram" })]));
    } else {
      panel.appendChild(h("p", { class: "hint", text: "The Telegram bot has not been set up yet." }));
    }
  }

  // ----------------------------------------------------------------- router

  function route() {
    var token = ++renderToken;
    var hash = location.hash.replace(/^#/, "") || "/";
    var m;
    document.querySelectorAll("nav a").forEach(function (a) { a.removeAttribute("aria-current"); });
    function mark(name) {
      var a = document.querySelector('nav a[data-nav="' + name + '"]');
      if (a) a.setAttribute("aria-current", "page");
    }
    if (hash === "/new") { mark("new"); viewNew(); }
    else if (hash === "/account") { mark("account"); viewAccount(); }
    else if (hash === "/verify") { mark("verify"); viewVerify(); }
    else if ((m = hash.match(/^\/post\/(\d+)$/))) { viewPost(parseInt(m[1], 10), token); }
    else { mark("home"); viewHome(token); }
    window.scrollTo(0, 0);
  }

  // ------------------------------------------------------------------- boot

  function boot() {
    var mainnet = NET === "mainnet";
    document.querySelectorAll("#net-bar [data-net]").forEach(function (a) {
      if (a.getAttribute("data-net") === NET) a.setAttribute("aria-current", "true");
      a.addEventListener("click", function (e) { e.preventDefault(); if (a.getAttribute("data-net") !== NET) switchNet(a.getAttribute("data-net")); });
    });
    if (mainnet) {
      var fb = document.querySelector(".foot-base p");
      if (fb) fb.textContent = "Runs on Gno.land mainnet with real GNOT. This is unaudited hackathon software, and the website limits each deposit and goal to " + (C.maxGnot || "a small number of") + " GNOT. Your key signs actions on this device, and the site never holds your money.";
    }
    var fr = document.getElementById("foot-realm");
    if (fr) fr.textContent = C.realm + " on " + C.chainId;
    drawWallet();
    resume().then(function () { drawWallet(); route(); });
    // A link like t.me/<bot>?startapp=post_7 opens that post inside Telegram.
    try {
      var tw = window.Telegram && window.Telegram.WebApp;
      var sp = tw && tw.initDataUnsafe && tw.initDataUnsafe.start_param;
      var m = sp && /^post_(\d{1,9})$/.exec(sp);
      if (m && !location.hash) location.hash = "#/post/" + m[1];
      if (tw && tw.ready) tw.ready();
    } catch (e) { /* not inside Telegram */ }
    window.addEventListener("hashchange", route);
    route();
  }

  boot();
})();

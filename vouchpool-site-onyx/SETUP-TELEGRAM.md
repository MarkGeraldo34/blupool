# Telegram verifier setup

1. Bot: in Telegram, message @BotFather, send /newbot, pick a name and a username ending in `bot`.
   Then /setmenubutton, choose your bot, send the site address (https://blupool.vercel.app) and a button label such as "Open Vouch Pool".
2. Verifier key: `gnokey add verifier` (write down the phrase, keep it private), fund the address from the faucet,
   then from your main key: `gnokey maketx call -pkgpath <realm> -func SetVerifier -args <verifier address> ...`
3. Secret for hashing Telegram IDs: `python3 -c "import secrets;print(secrets.token_hex(32))"`
4. Vercel > Project > Settings > Environment Variables:
   TELEGRAM_BOT_TOKEN, VERIFIER_MNEMONIC, ID_HASH_SECRET (all three marked Sensitive),
   TG_ID_CUTOFF (highest Telegram ID counted as 4+ years old), REALM_PATH, RPC_URL. (There is no gas gift: the verifier never sends GNOT to vouchers.)
5. Redeploy, set `verifierUrl` in config.js to https://t.me/<botusername>.

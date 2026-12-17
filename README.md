# Blupool

Community-backed giving on Gno.land, built for the Gnome Tavern hackathon.

Someone posts a need and shows proof. A donor locks GNOT in the realm's escrow and chooses how many verified community members must vouch before the money moves. When the vouch count reaches that number, the funds go straight to the author. If it never does, the donor takes the money back after 7 days.

Blupool is the website. Vouch Pool is the name of the realm (the smart contract) behind it.

## Links

| | |
|---|---|
| Website | https://blupool.vercel.app |
| Realm, Onyx testnet (chain ID `onyx-1`) | `gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool8` |
| Realm, Gno.land mainnet (chain ID `gnoland-1`) | `gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool8` ([view on gnoweb](https://gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool8)) |
| Demo video | https://youtu.be/JRFHIKW89rQ?si=tILd1bevK0S6csZl |
| Source | https://github.com/MarkGeraldo34/blupool |

## How it works

1. **Post.** An author publishes a need with a title, a description and proof (a link or a document hash). One open post per author.
2. **Deposit.** A donor locks GNOT on the post and picks a vouch count, which must be above the post's current count.
3. **Vouch.** A verified voucher reads the proof and vouches. Each address can vouch once per post, and never for its own post.
4. **Release.** When the vouch count reaches the donor's number, the deposit is paid out in the same transaction: **98% to the author and 2% to the Blupool treasury** (see "Platform fee"). The donor earns one in-app point per whole GNOT, counted on the full deposit.
5. **Expire.** A deposit that is not released within 7 days can be reclaimed by the donor.

### Platform fee

Blupool keeps **2% of every deposit that is released** to cover running the app. The fee is taken in the same transaction as the release, rounded down (a 1 GNOT deposit pays 0.02 GNOT, so the author receives 0.98 GNOT). It applies only to released deposits: a deposit that expires, is reclaimed, or is returned because a post was frozen pays no fee.

The fee goes to a treasury address set in the realm. It starts as the deployer's address, and only the treasury address can change it (`SetTreasury`). The realm exposes `Treasury()` and `FeesPaid()`, and the `Released` event includes the fee, so anyone can check where the fees went. The fee is in the current realm (`vouchpool8`) and in `vouchpool6`; the earliest v2 realm (`vouchpool2`) has no fee.

### Points and BluPerks

Donors earn one point per whole GNOT released. Points are recorded in the realm and shown in the app. They carry no value yet.

**BluPerks** is the planned rewards programme for point holders. It is meant to give people who support Blupool early a way to earn tokens from opportunities across the Gno.land ecosystem, such as partner campaigns, community rewards and ecosystem airdrops. The more points a holder has, the better their access to those opportunities.

**Status: planned, not built.** Nothing in the realm or the website pays tokens or reads points for rewards yet, and no partner programme has been agreed. What exists today is the points record that BluPerks will build on, so donors who give early are counted when it launches. The fairness fixes below come first, so that points cannot be farmed before they are worth something.

### Points and fairness

Points are earned by donors (1 per whole GNOT released) and have no use yet. Someone could try to farm them by running several wallets: one posts, another deposits, a third vouches, and the money goes round again.

**What already limits this today**

- **The 2% fee.** Every released deposit sends 2% to the treasury, so each loop costs the farmer 2% of the volume. Earning 1,000 points this way costs about 20 GNOT.
- **Verified vouchers.** A release needs vouchers with Telegram accounts at least 4 years old, with one Telegram account per address. A farmer needs real, old accounts, not just new wallets.
- **One open post per author.** A post closes after two released deposits, and a minimum deposit of 1 GNOT applies.

This does not stop a determined person with several real accounts. The aim is to keep farming more expensive than the points are worth.

**Plan before points get a real use**

1. **Count distinct people, not volume.** Give points once per donor and author pair, or with diminishing returns after the first few.
2. **Verify donors too.** Donors verify through the Telegram bot, and no points are paid when the donor, author and a voucher share a Telegram identity.
3. **Limit repeat vouching.** Cap how often the same voucher can vouch for the same author or donor, so a small ring cannot release each other's money repeatedly.
4. **Delay the points.** Credit them after a cool-down and take them back if the post is reported and frozen.
5. **Keep rewards small compared with the fee.** No reward should be worth more than the 2% it costs to earn it.

These are not built yet. Points cannot be redeemed, so there is nothing to farm today, and these rules will go in before they can.

### Deployments: testnet and mainnet

The same realm, `vouchpool8`, is deployed on both networks under the same address and path.

| | Onyx testnet | Gno.land mainnet |
|---|---|---|
| Chain ID | `onyx-1` | `gnoland-1` |
| Realm path | `gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool8` | the same path |
| Block | 1854631 | 2325306 |
| Transaction | `xNqpmudkO6EFuU7C9ZUKVKSlVeoYzo6sbraYIMDd1wE=` | `+SUBV7iYv6b/sRpqkRR8+2XyJARzoSTwZwGQLFWXPKY=` |
| Package review (GPAS) | Passed | Passed and enabled; it answers `Render("")` |
| Used by | The website and the Telegram bot: use the Testnet / Mainnet switch at the top of the site (`?net=mainnet` opens mainnet) |

You can read the mainnet realm yourself:

```
gnokey query vm/qeval -remote https://rpc.gno.land:443 \
  -data 'gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool8.Render("")'
```

The website serves both networks. It opens on the testnet, and a switch at the top changes to mainnet. On mainnet the same actions work with real GNOT: posting, vouching, depositing and appeals. The site shows a warning that this is unaudited hackathon software, and it limits one deposit and one goal to 10 GNOT. That limit is in the website only, not in the realm, and is set in `config.js` (`maxGnot`).

Anyone using mainnet should keep amounts small. The realm has not had an independent audit, and the protections listed below are not built.

The Telegram verifier is one key. It is the verifier on both realms, and it needs a little mainnet GNOT to pay gas when it marks a voucher as eligible. Vouchers verify separately on each network.

On mainnet, the deployer address is both the verifier and the treasury, as it is the default on a fresh realm.

**The verifier wallet never sends GNOT to anyone.** There is no gas gift for new vouchers: the code that once did this was removed, so it cannot be switched back on by a setting. Vouchers get test GNOT from the faucet linked in the site footer.

### Who can vouch

Vouchers prove they have a Telegram account that is at least 4 years old. They open the Blupool Telegram Mini App, a small server function checks Telegram's signed login data, and a verifier address marks the voucher's wallet address as eligible on chain. Only a keyed hash of the Telegram ID is stored, never the ID itself. One Telegram account can be linked to one wallet address.

### Author details and funding goal

*In the current realm (`vouchpool8`). The website switches it on with `postDetails: true` in `config.js`.*

- **Who is asking.** The author must give a name and an email address or phone number when posting. They are stored on the chain, so anyone can read them and they cannot be removed. Vouchers and donors use them to check the author is a real person. Authors should only use a contact they are happy to make public.
- **How much is needed.** The author states a goal in GNOT (1 to 1,000,000), before Blupool's 2% fee.
- **Deposits are capped.** A deposit cannot be larger than what the post still needs. The first donor can give the whole goal or less (at least 1 GNOT). The post page shows the author's name, not their wallet address.
- **The rest is kept for the second donor.** If the first deposit is smaller than the goal, the second donor must give exactly the remainder: not less, not more. The post closes after two released deposits, or earlier once the goal is reached.
- Expired or reclaimed deposits do not count towards the goal.

### Funding rules

The site shows and enforces these rules: a post takes **one deposit at a time**, and after **two deposits are released** the post closes. An expired or reclaimed deposit does not use up one of the two slots. A funded post shows a green note with a check mark for each released deposit.

Where the rules are enforced:

| Rule | Earliest realm (`vouchpool2`) | Current realm (`vouchpool8`) |
|---|---|---|
| One deposit waiting at a time | Website only | On chain |
| Post closes after 2 released deposits | Website only | On chain |
| Distinct vouch thresholds | On chain | Implicit |
| 7-day expiry, 1 GNOT minimum, one open post per author | On chain | On chain |
| 2% platform fee on released deposits | Not in v2 | On chain |

The current realm passes its tests with `gno test`. It was deployed to the Onyx testnet on 14 December 2026 and to Gno.land mainnet on 16 December 2026. Both deployments passed the package review and answer queries on chain. Because these rules are on chain, someone sending transactions by hand cannot bypass them.

## Fake and misleading proof

The chain cannot check whether a proof is true. It sees a link or a hash. So the design does not try to prove truth. It makes careless vouching harder, makes a faker's history visible, and keeps the money locked until real people have looked.

### What is built

| Protection | How it helps |
|---|---|
| **Money moves only after vouches.** | Nothing is released on a post that nobody has verified. |
| **Donors choose the bar.** | A donor who wants more certainty sets a higher vouch count. |
| **Vouchers need an aged Telegram account, one per wallet.** | Raises the cost of creating many fake vouchers. |
| **Deposits expire after 7 days and can be reclaimed.** | A post that never convinces anyone costs the donor nothing. |
| **Author history on every post.** | Shows the author's earlier needs, how many closed, and how many deposits were released to them. A first-time author is labelled as such. The page says plainly that a clean history is not proof. |
| **Proof checklist before vouching.** | A short list of checks sits above the Vouch button. A voucher must tick "I opened the proof and checked it against this post" before the button turns on. |
| **Proof reminder on deposits.** | The deposit form tells the donor to read the proof first. |
| **One deposit at a time, two in total.** | Limits how much money a single fake post can collect. |

### Built into the current realm and the website

These are in the current realm (`vouchpool8`, and `vouchpool6`) and the website, and are tested in the realm's unit tests and in a browser against sample data. They are switched on with `realmV3: true` in `config.js`, which is how the site is configured for `vouchpool8`.

| Protection | How it works |
|---|---|
| **Report button** | Donors on a post and verified vouchers can report it, once each. The author cannot. Two reports freeze the post for good. |
| **Frozen posts** | Nothing is released, no new deposit or vouch is accepted, and donors can reclaim their deposits at once instead of waiting 7 days. When every deposit is back, the post closes. |
| **Proof fingerprint** | When posting, the author attaches the proof document. The browser computes its SHA-256 and the realm stores it. The document itself is never uploaded, and the fingerprint can never change. |
| **Check a document** | Anyone can drop the file they were shown onto the post page and see whether it matches the author's fingerprint. |
| **Proof link lock** | The author can fix the proof link only until the first vouch or deposit. After that the realm refuses changes, so the link cannot be swapped once people have relied on it. |

### Checking a document you were shown

The post page has a box called "Check a document you were shown". It is for vouchers and donors, not for the author.

When someone posts, the website computes a SHA-256 fingerprint of their proof document and the realm stores it. The file itself is never uploaded. The author keeps it and shows it to people who ask. Anyone can then check that the file they were given is the one the author committed to:

1. Get the document the author showed you, for example a file sent to you or downloaded from the proof link.
2. Open the post page, find "Check a document you were shown" and choose the file. Its fingerprint is worked out in your browser, and the file is not uploaded.
3. The page says whether it matches the author's fingerprint.

| Result | What it means |
|---|---|
| **Match** | This is exactly the file the author committed to when posting. It has not been edited or swapped since. |
| **No match** | The file is different, even by one pixel. Either it was changed or it is not the original. Do not vouch until the author explains. |

A match does **not** prove the document is genuine. A fake bill that was fingerprinted when the post was made will still match. The check only shows that the file has not changed since the author committed to it. Vouchers still have to read the document and compare it with the post. It guards against one specific trick: showing the chain one document and the people being asked for help another.

### Appeals

A frozen post can be appealed. This is in the current realm (`vouchpool8`) and the website. The website shows appeals only when the connected realm supports them, so it also works with `vouchpool6`.

| Step | What happens |
|---|---|
| **Appeal** | Only the author of a frozen post can appeal, once, with a reason of up to 300 characters. Donors can still take their deposits back while the appeal waits. |
| **Review** | The reviewer is the verifier address. It cannot decide an appeal on its own post. It can uphold or deny. |
| **Upheld** | The post is unfrozen and the reports are cleared. A post that closed only because every deposit was taken back opens again, unless its author has started another post since. |
| **Denied** | The post stays frozen for good. |
| **Reports after an upheld appeal** | The people who already reported cannot report again, so it takes two new reports to freeze the post a second time. That second freeze cannot be appealed. |

The reviewer is a single trusted address, the same one that verifies vouchers, so this is a human decision and not a trustless one. A later version could use a panel of verified vouchers instead.

### Ideas not built yet

1. A challenge window of 24 to 48 hours after the vouch count is reached, during which a report can pause the release.
2. A refundable author bond that goes to donors if the post is confirmed fake.
3. Caps on how much a new author can receive, rising after a clean post.
4. A rule that links the vouch count to the deposit amount.
5. Voucher accountability, so vouchers on confirmed fake posts lose eligibility or weight.

### What this does not solve

- A convincing fake document will pass vouchers who do not look closely.
- Someone with several old Telegram accounts could still run fake vouches. The one-account-per-wallet rule stops reuse, not many accounts.
- Two people with eligible accounts could report an honest post and freeze it. The author can appeal once, and the reviewer decides, but the decision still rests on one reviewer address.
- Reports can only stop money that has not moved. Without a challenge window, a deposit is released the moment the vouch count is reached.
- The earlier v2 realm has no reports and no fingerprint. The proof link there is only visible, not committed.

Blupool is a hackathon project. Its demo runs on the testnet, and the mainnet realm is deployed but should not hold real funds without an audit and the protections above.

### Your account page

The Account page is a small wallet for the key the site made in your browser (or for Adena).

- **Balance card.** Shows your GNOT balance, the network (testnet or mainnet), a refresh button and your address with a copy button.
- **Deposit.** Shows your address to receive GNOT. On testnet it links to the faucet. On mainnet it warns to use the Gno.land network (`gnoland-1`) only.
- **Send.** Sends GNOT to another Gno.land address. It checks the address format, the amount and that you have enough for the amount plus the network fee. The network fee is 1 GNOT on top of the amount. On mainnet it asks you to confirm first.
- **Withdraw.** The same transfer, meant for moving GNOT out to your own exchange or wallet. It adds a tick box to confirm the address and network. There is no memo field, so check the exchange's deposit screen to see whether it needs one.
- **Points.** Shows your points and whether you are a verified voucher.
- **Backup and removal.** Show your 24-word phrase or remove the key from this device. This is kept behind one tap.
- The wallet icon in the header opens this page once you are signed in.

## How it is built

| Part | What it is |
|---|---|
| Realm | Gno code in `realm/`: posts, deposits, vouches, expiry, points, verifier role |
| Website | Plain HTML, CSS and JavaScript, no build step, on Vercel. Fonts are hosted in `fonts/` |
| Accounts | A key is created in the browser and signs transactions there. Adena is optional |
| Reads | The site calls `/api/rpc`, a Vercel function that forwards read queries to a Gno node and falls back to a second node |
| Verification | `/api/verify` checks Telegram's signed login data and calls the realm as the verifier |

More detail: `vouchpool-site/README-site.md` (site) and `vouchpool-site/SETUP-TELEGRAM.md` (bot and environment variables).

## Status: what was tested

Tested:

- The realm's unit tests (`gno test .`) pass for `vouchpool8`, including the 2% fee calculation and the appeal rules.
- The site was exercised in a headless browser against sample data: creating and restoring an account, posting, the vouch checklist, the deposit form, author history, share links, search and filters, at phone and desktop widths.
- The Telegram login check has 11 automated tests.
- A need was posted from the website's built-in account to the Onyx testnet on the earlier v2 realm.
- `vouchpool6`, `vouchpool7` and `vouchpool8` are deployed on the testnet and return their page when queried. `vouchpool8` is also deployed on mainnet and returns its page there.
- On the live `vouchpool8` realm, with the website and the Telegram bot: a voucher verified through the bot, a need was posted with the author's name, contact and goal, and a vouch, a deposit capped at the goal, a release with the 98% / 2% split and the exact-remainder rule for the second donor all worked.

- On Gno.land mainnet (`gnoland-1`), using the website's Mainnet switch with small amounts of real GNOT, the whole flow ran to the end: a voucher was verified through the Telegram bot, a need was posted with the author's name, contact, a 2 GNOT goal and a proof fingerprint, a 1 GNOT deposit was made and released at 1 vouch, then a second 1 GNOT deposit (the exact remainder) was made and released at 2 vouches. The post is fully funded. `Render("post/0")` shows "Goal 2000000ugnot, released 2000000ugnot, still needed 0ugnot, vouches 2, released deposits 2 of 2".

- On Gno.land mainnet, a withdraw from the Account page was tested with real GNOT. The 1 GNOT network fee was charged as the page states.

Not yet confirmed end to end:

- On mainnet: the 98% / 2% split of the released deposits is not shown by `Render`. It is covered by the unit tests and was confirmed on the testnet.
- Reports and appeals on the live testnet (they are covered by the realm's unit tests and by browser tests against sample data).
- The 4-year age check uses an estimated Telegram ID cutoff that is set in an environment variable. It is an approximation, not an official figure.

## Known issues

- **New packages take time to become readable.** Packages deployed to Onyx and to mainnet go through a review queue (GPAS), followed by a short delay before they are enabled. While a package waits, the indexer shows the deployment as successful but queries return "package not found". `vouchpool6`, `vouchpool7` and `vouchpool8` have passed this step. `vouchpool7` (same code without author details and goals) stays deployed as a fallback. The earlier test deployments `vouchpool3`, `vouchpool4`, `vouchpool5` and `probe1` can be ignored.
- Vouchers verified on an earlier realm do not carry over to `vouchpool8`, because eligibility is stored per realm. Vouchers verify again on the current realm.
- The Onyx RPC nodes are sometimes slow or return 502 errors. The site retries and falls back to a second node.

## Run it yourself

```sh
cd vouchpool-site
python3 dev_server.py --mock     # sample data, no chain needed
```

Realm tests:

```sh
cd realm
export GNOROOT=~/gno
gno test .
```

Deploying the realm and the site is described in `vouchpool-site/README-site.md`.

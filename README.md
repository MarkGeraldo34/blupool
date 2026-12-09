# Vouch Pool

A social escrow realm for Gno.land, built for the Gnome Tavern hackathon.

Someone posts a need with proof. Donors lock GNOT on that post and choose how many community vouches must happen before their money is released. When the vouch count reaches a donor's number, the funds go straight to the author and the donor earns points.

## Links

| | |
|---|---|
| Realm (Onyx testnet, chain ID `onyx-1`) | `gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool` |
| Website | https://pool3-blue.vercel.app |
| Demo video | _add link_ |
| Source | _add link_ |

## How it works

1. **Post.** An author calls `CreatePost(title, body, proof)`. Proof is a link or content hash. One open post per author.
2. **Fund.** A donor calls `Deposit(postID, threshold)` and sends `ugnot` with the transaction. The coins sit in the realm's escrow. Any number of donors can fund one post, up to 20 live deposits.
3. **Vouch.** An eligible member calls `Vouch(postID)`. Each address can vouch once per post and cannot vouch for its own post.
4. **Release.** When the vouch count reaches a deposit's threshold, that deposit is paid to the author in the same transaction, and the donor gets one point per whole GNOT.
5. **Expire.** Each deposit is locked for 7 days. After that it can no longer be released, and the donor calls `Reclaim(postID, depositID)` to take it back.
6. **Close.** Once every deposit is released or reclaimed, the author can call `ClosePost(postID)` and post a new need.

### Rules enforced on-chain

| Rule | Why |
|---|---|
| No two live deposits on a post share a threshold | One vouch releases at most one deposit, so there is no loop over donors in the vouch transaction |
| Threshold must be above the post's current vouch count, and at most 100 | Stops a deposit from releasing the moment it is made |
| Minimum deposit of 1 GNOT, exactly one coin type (`ugnot`) | Keeps accounting simple and points meaningful |
| Authors cannot fund or vouch for their own post | Basic self-dealing guard |
| Only addresses marked eligible by the verifier can vouch | See the verifier section below |
| Deposits are locked for 7 days, then reclaimable | Vouchers can trust that the money will not vanish while they decide |
| State is updated before coins move | Escrow accounting stays correct if a payment fails |
| Points are awarded only on release, scaled by amount | Farming points with fake posts costs real money |

Points are only a stored balance for now (`PointsOf(address)`). A later utility can read them.

### Public functions

| Function | Who can call it |
|---|---|
| `CreatePost(title, body, proof)` | Anyone with no open post |
| `Deposit(postID, threshold)` plus coins | Anyone except the post's author |
| `Vouch(postID)` | Eligible addresses |
| `Reclaim(postID, depositID)` | The donor, after the 7 days |
| `ClosePost(postID)` | The author, when no deposit is waiting |
| `MarkEligible(address)`, `RevokeEligible(address)`, `SetVerifier(address)` | The verifier |
| `PointsOf(address)`, `IsEligible(address)`, `Verifier()` | Read-only |

### Data for websites

`Render` also answers with JSON, so a frontend can read the realm without parsing text:

- `api/posts` lists the newest posts, up to 50
- `api/post/<id>` gives one post with its deposits and vouchers
- `api/me/<address>` gives eligibility and points for an address

## Who does the checking (Telegram, account at least 4 years old)

A realm cannot look at Telegram. The chain only knows addresses, so something off-chain has to say which addresses may vouch.

**How it works today:** one address, the verifier, is allowed to call `MarkEligible(address)`. The deployer starts as the verifier. A member sends their Gno address to the verifier, who checks the Telegram account by hand and, if it qualifies, marks the address on-chain. Nothing about the Telegram account is stored on-chain, only a yes or no.

**What is planned:** a small Telegram bot run by the verifier key. The member would send their address to the bot and prove they own it by signing a challenge. The bot would estimate the account's age and call `MarkEligible` if it passes. Telegram does not publish creation dates, so any such check can only estimate age, for example from the numeric user ID. **The bot is not built yet.**

Trust model, stated plainly: the verifier is a trusted party for eligibility. Everything else (escrow, thresholds, release, expiry) is enforced by the realm. The verifier can be handed to another address with `SetVerifier`, and a member can be removed with `RevokeEligible`.

## What has been tested

- **Unit tests:** `gno test .` passes. They cover the helper functions (points, expiry, threshold and deposit counting, JSON escaping).
- **Full flow on a local `gnodev` chain:** the verifier marked a voucher eligible, an author posted a need, a donor locked 2 GNOT at 1 vouch, the voucher vouched, and the 2 GNOT moved to the author. The donor's points rose to 2.
- **Rules that must refuse, on the local chain:** a vouch from an address that is not eligible, a second deposit on a vouch count already in use, and a reclaim before the 7 days are up. All three failed as intended.
- **Testnet:** the realm is deployed on Onyx and answers `Render` queries (it shows an empty feed).
- **Not yet tested on the testnet:** the full post, deposit, vouch and release flow.

## Run it yourself

Install the Gno tools from https://docs.gno.land/builders/getting-started/ and clone the Gno source, then set `GNOROOT` to it so `gno` can find its standard library.

```
gno test .
```

For the full flow, create four throwaway keys and start a local chain with the first as deployer, so it becomes the verifier:

```
gnokey add alice && gnokey add bob && gnokey add carol && gnokey add dave
gnodev -deploy-key alice .
```

Then, in another terminal (local module path `gno.land/r/dev/vouchpool`):

```
# alice (verifier) marks dave eligible
gnokey maketx call -pkgpath "gno.land/r/dev/vouchpool" -func "MarkEligible" \
  -args "<dave g1 address>" \
  -gas-fee 1000000ugnot -gas-wanted 20000000 -chainid dev -remote http://localhost:26657 -broadcast alice

# bob posts a need
gnokey maketx call -pkgpath "gno.land/r/dev/vouchpool" -func "CreatePost" \
  -args "Need help with rent" -args "Details here" -args "https://example.com/proof" \
  -gas-fee 1000000ugnot -gas-wanted 20000000 -chainid dev -remote http://localhost:26657 -broadcast bob

# carol deposits 2 GNOT, released at 1 vouch
gnokey maketx call -pkgpath "gno.land/r/dev/vouchpool" -func "Deposit" \
  -args "0" -args "1" -send "2000000ugnot" \
  -gas-fee 1000000ugnot -gas-wanted 20000000 -chainid dev -remote http://localhost:26657 -broadcast carol

# dave vouches: the deposit releases to bob
gnokey maketx call -pkgpath "gno.land/r/dev/vouchpool" -func "Vouch" \
  -args "0" \
  -gas-fee 1000000ugnot -gas-wanted 20000000 -chainid dev -remote http://localhost:26657 -broadcast dave
```

## Deploy to a testnet

The module path in `gnomod.toml` must match the path you deploy to. Replace the address with yours:

```
gnokey maketx addpkg \
  -pkgpath "gno.land/r/<your g1 address>/vouchpool" -pkgdir . \
  -gas-fee 1000000ugnot -gas-wanted 50000000 -max-deposit 10000000ugnot \
  -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 \
  -broadcast <your key name>
```

## The website

The website is plain HTML, CSS and JavaScript. It lists open needs, shows each post with its deposits on a ladder, and has forms for posting, depositing and vouching. It reads the realm through the JSON routes above and sends transactions through the Adena wallet. Each action also has a button that copies the equivalent `gnokey` command, so every step works without a wallet. The site text and the realm address live in one file, `config.js`.

## Known limits

- **Proof cannot be checked on-chain.** The vouch threshold and the eligible-voucher set are the defense. A group of eligible accounts that collude can still push through a fake post.
- **Telegram account age is an estimate,** and eligibility is decided by one trusted verifier, by hand for now.
- **No early withdrawal, by design.** A donor gets money back only after the 7 days. To allow earlier withdrawal, remove the expiry check in `Reclaim`.
- **Adena support is untested.** The wallet buttons follow the Adena docs, but I could not test them against a real wallet. The `gnokey` command buttons are the dependable path until that is checked.
- **Points are only a number.** They have no use yet.
- **Testnet only.** This has not been audited and should not hold real funds.

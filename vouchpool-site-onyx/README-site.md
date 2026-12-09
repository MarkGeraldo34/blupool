# Vouch Pool website

A plain HTML, CSS and JavaScript site. No build step. It reads the realm through a small proxy and sends transactions through the Adena wallet.

## Files

| File | What it does |
|---|---|
| `index.html`, `style.css`, `app.js` | The site |
| `config.js` | The one file you edit: realm path, chain ID, fees, verifier link |
| `api/rpc.js` | Vercel function that forwards read-only queries to a Gno node |
| `dev_server.py` | Runs the site on your computer, with or without a chain |
| `vercel.json` | Security headers |

## 1. Try it with sample data (no chain needed)

```sh
cd vouchpool-site
python3 dev_server.py --mock
```

Open http://localhost:3000. You see three sample posts. The wallet buttons need the Adena extension and a real realm, so they stay disabled here.

## 2. Try it against your local chain

First update the realm (see the note below), then in one terminal:

```sh
cd ~/vouchpool
export GNOROOT=~/gno
gnodev .
```

and in another:

```sh
cd vouchpool-site
python3 dev_server.py
```

`config.js` already points at `gno.land/r/dev/vouchpool` on chain `dev`.

## 3. Deploy the realm to the testnet

Use the steps in the realm README. Note the final realm path, for example `gno.land/r/g1youraddress/vouchpool`, and the current testnet chain ID from the Gno networks docs.

## 4. Edit config.js

```js
realm: "gno.land/r/g1youraddress/vouchpool",
chainId: "<current testnet chain id>",
publicRpc: "https://rpc.latest.testnets.gno.land:443",
```

## 5. Publish on Vercel at pool3.vercel.app

1. Push the `vouchpool-site` folder to a GitHub repository.
2. On Vercel, choose Add New, then Project, and import that repository.
3. Set the project name to `pool3`. If the name is free, the address is `pool3.vercel.app`. If it is taken, Vercel suggests another name.
4. Framework preset: Other. Leave the build command and output directory empty.
5. Optional: add an environment variable `RPC_URL` to use a different Gno node. The default is `https://rpc.latest.testnets.gno.land:443`.
6. Deploy, open the address, and check that the open-needs list loads.

## What is not verified

I could not run any of this against a real Gno chain or the Adena wallet from where I built it. Check these first when you test:

- **Reading the chain.** The site sends a standard `abci_query` request with path `vm/qrender`. If the list shows "The chain reply had an unexpected shape", paste the message back and the request shape needs adjusting.
- **Adena.** The transaction message follows the Gno docs example (`/vm.m_call` with `DoContract`). The docs do not say how coins are written in `send` (the site sends `2000000ugnot`) or how the wallet picks a network. Switch Adena to the same network as `chainId` before you try an action. If the wallet rejects the fee, raise `gasFee` in `config.js`.
- **The gnokey fallback.** Every action has a Copy gnokey command button, so you can complete any step without the wallet.

## Safety notes

- Post text comes from strangers. The site writes it into the page as plain text only, and a proof is a link only if it starts with http or https.
- `api/rpc.js` allows only `abci_query` and `status`, so it cannot be used to send transactions.

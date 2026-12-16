// Edit this file when you move from the local chain to the testnet.
window.VOUCHPOOL_CONFIG = {
  appName: "Vouch Pool",

  // The realm's path on chain. Locally this is gno.land/r/dev/vouchpool.
  // On the testnet use the path you deployed, e.g. gno.land/r/g1youraddress/vouchpool
  realm: "gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool8",

  // Chain ID shown in commands and checked against the wallet's network.
  // Local gnodev uses "dev". For the testnet, use the current chain ID from
  // https://docs.gno.land/resources/gnoland-networks/
  chainId: "onyx-1",

  // Public RPC address printed in the "Copy gnokey command" buttons.
  // The website itself reads the chain through /api/rpc (see README-site.md).
  publicRpc: "https://rpc.onyx.testnets.gno.land:443",

  // Reads go through the site's own /api/rpc endpoint.
  proxyPath: "/api/rpc",

  // Verifier function (checks the Telegram identity and marks the address on chain).
  verifyPath: "/api/verify",

  // True for vouchpool6 (and v3 or newer): reports (2 reports freeze a post),
  // a proof fingerprint (SHA-256) locked after the first vouch or deposit,
  // one-deposit-at-a-time rules and the 2% platform fee.
  // Set it to false only if you point back at the older vouchpool2 realm.
  realmV3: true,

  // True once the realm at the path above is vouchpool8 or newer. It stores the
  // author's name and contact and the amount needed (the goal), and caps each
  // deposit at what the post still needs. Leave it false for vouchpool8 or older,
  // whose CreatePost does not take these values.
  postDetails: true,

  // The site shows two networks with a switch at the top. The settings above are
  // the testnet ones. On mainnet people use real GNOT: "real" shows a warning, and
  // "maxGnot" is a limit the website puts on one deposit and on a goal (the realm
  // itself has no such limit). Raise or remove maxGnot once the realm has been audited.
  networks: {
    testnet: { chainId: "onyx-1", publicRpc: "https://rpc.onyx.testnets.gno.land:443", real: false },
    mainnet: { chainId: "gnoland-1", publicRpc: "https://rpc.gno.land:443", real: true, maxGnot: 10 }
  },
  defaultNetwork: "testnet",

  // Transaction fee settings sent to the wallet. If the wallet says the fee is
  // too low, raise gasFee. Units are ugnot.
  gasFee: 2000000,
  gasWanted: 50000000,

  // Where people go to get verified as a voucher, for example a link to your
  // Telegram bot like "https://t.me/YourBotName". Leave empty until it exists.
  verifierUrl: "https://t.me/Vouchpool_bot"
};

# GIWA PUMP

A responsive static website concept for a community launchpad on GIWA Sepolia.

## Current status — important

This repository is a **front-end preview**, not a live launchpad yet.

- Wallet connection uses the browser's injected EVM provider (for example MetaMask).
- The network helper uses GIWA Sepolia chain ID `91342` and the public RPC documented by GIWA.
- Market cards are fictional demo content.
- Token creation, swaps, bonding curves, fee collection and Ammora contract calls are **not implemented**.
- Do not describe demo cards as deployed tokens or claim real trading volume.
- Do not send real funds. This is a testnet project.

The current Ammora documentation and SDK versions can change. Before implementing transactions, follow the current official guides:
- https://docs.ammora.org/
- https://docs.ammora.org/guides/sdk-quickstart
- https://docs.ammora.org/guides/launchpad
- https://www.npmjs.com/package/@ammora-protocol/sdk

Ammora's docs describe GIWA Sepolia (chain ID 91342). Verify the current deployment catalog and package version before writing transactions. Keep private keys out of the browser and source code. A connected wallet should sign transactions itself after showing the user the exact operation.

## Deploy with GitHub Pages (free)

1. Sign in to GitHub and create a **new public repository** named `giwa-pump`.
2. Upload `index.html`, `styles.css`, `app.js`, and this `README.md` to the repository root. (You can upload the ZIP contents; do not upload the ZIP itself as the website.)
3. Open the repository's **Settings → Pages**.
4. Under **Build and deployment**, choose **Deploy from a branch**.
5. Select branch `main` and folder `/ (root)`, then click **Save**.
6. Wait for GitHub Pages to publish. The URL should be:
   `https://YOUR-GITHUB-USERNAME.github.io/giwa-pump/`
7. Replace `YOUR-GITHUB-USERNAME` with your actual GitHub username.

If you want the shorter URL `https://YOUR-GITHUB-USERNAME.github.io/`, create the repository with the exact name `YOUR-GITHUB-USERNAME.github.io` instead. The project/repository name must match the URL rules.

## Local preview

Open `index.html` in a browser. For best results, use a local static server or GitHub Pages.

## Before submitting to an Ammora mission

1. Deploy the site and verify it loads publicly over HTTPS.
2. Implement and verify a real Ammora SDK flow according to the current official launchpad guide.
3. Replace the demo market cards with real on-chain reads, or keep them clearly labelled as examples.
4. Do not claim that a token was launched unless its transaction is confirmed on GIWA Sepolia.
5. Publish a truthful X post with the public site URL and a short build description.
6. Submit the X post URL to the mission. Reward amount and approval are determined by Ammora.

## Project files

- `index.html` — page structure and content
- `styles.css` — responsive visual design
- `app.js` — wallet connect, GIWA Sepolia switch helper, demo filters

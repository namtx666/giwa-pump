# GIWA PUMP

GIWA PUMP is an independent launchpad project for GIWA Sepolia, configured from the Ammora Builder prompt.

## Project configuration

- Launchpad name: GIWA PUMP
- Preferred owner fee: 1.5% (preference only; the final rate must be accepted by the on-chain Config and supported fee rules)
- Network: GIWA Sepolia
- Chain ID: 91342
- Ammora SDK: 0.4.4 (exact dependency pin)
- Wallet: injected EVM wallet, with explicit preference for OKX Wallet when available

## Current implementation stage

This branch adds a Vite build, the exact Ammora SDK dependency, an OKX-compatible wallet connection, and a read-only deployment check that loads the SDK's GIWA Sepolia auto-route catalog and checks that the Config Registry and Launch Factory addresses contain bytecode.

**No on-chain transaction is sent by this branch.** It does not yet register a launch Config, create tokens, buy or sell, migrate a curve, or claim fees. A bytecode-presence check is not a full runtime-hash attestation. Those features must be implemented against the actual SDK 0.4.4 exports and reviewed deployment/runtime data before signing is enabled.

## Local development

Requires Node.js 24.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite.

Build the static site:

```bash
npm run build
npm run preview
```

The Vite base path is configured for GitHub Pages at `/giwa-pump/`.

## GitHub Pages

The workflow in `.github/workflows/deploy.yml` builds the app and deploys the `dist` directory whenever commits reach `main`. In repository Settings → Pages, set the source to **GitHub Actions**.

## Security

- Never put a seed phrase, private key, API secret or wallet password in this repository.
- Wallet signatures are always requested from the user's own wallet.
- The first integration stage is read-only. Do not sign any launch or approval transaction until the complete request, recipient, fee split, token supply, curve, graduation reserves and deployment have been reviewed.
- GIWA Sepolia is a testnet. Do not use real funds.

## Official references

- Builder prompt: https://ammora.org/builders#launchpad-builder
- SDK package: https://www.npmjs.com/package/@ammora-protocol/sdk
- Launchpad guide: https://docs.ammora.org/guides/launchpad
- SDK quickstart: https://docs.ammora.org/guides/sdk-quickstart

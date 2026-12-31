# GIWA PUMP

GIWA PUMP is a preview-first token launchpad for **GIWA Sepolia** using the exact Ammora TypeScript SDK version required by the Builder task.

## Project configuration

- Project: GIWA PUMP
- Requested owner-fee preference: 1.5% (preference only; it cannot override an immutable on-chain Config)
- Network: GIWA Sepolia
- Chain ID: 91342
- RPC: https://sepolia-rpc.giwa.io
- Ammora SDK: `@ammora-protocol/sdk@0.4.4` (exact pin)
- Wallet: injected EVM wallet; OKX Wallet is supported

## Implemented

- SDK deployment-catalog verification and selected-Config read-only preflight.
- Preview-first registration of a safer Config #4 clone that changes only `leftoverReceiver` to the connected original Config owner wallet.
- Static Config #4 curve, threshold, destination-liquidity and supply-budget qualification.
- Token creation preview, simulation, gas estimate and explicit wallet confirmation (currently fail-closed for Config #4 because its leftoverReceiver is zero).
- LaunchCreated event discovery from the GIWA Explorer.
- Token/curve authentication against the pinned GIWA V4 LaunchFactory and fee policy.
- Bonding-curve buy and sell quotes at a finalized block, 1% minimum-output slippage, call simulation and estimated network fee.
- Exact-amount token approvals; approval and swap are separate transactions.
- ETH-to-WETH wrapping with a separate preview and network-fee estimate.
- Graduation progress, destination-pool view, migration simulation and explicit migration confirmation.
- Read-only Creator/Partner surplus-claim and leftover-token withdrawal previews for migrated curves.
- Local setup and this GIWA Sepolia testnet walkthrough.

## Important fee choice

The Builder preference is **1.5%**. The reviewed Config #4 does not implement that preference:

- `cliffFeeBps = 125`: actual curve fee is **1.25%**.
- `creatorShareOfNonProtocolBps = 8000`: creator receives 80% of non-protocol fees; the remaining share follows the registered partner settings.

The app displays this mismatch and requires explicit acceptance of Config #4's registered terms. It does not silently alter Config values. To use exactly 1.5%, a separately registered and reviewed Config is required.

## Config #4 reserve qualification

At finalized block **45371483**, the read-only CI audit passed SDK Config validation, deployment verification, exact curve reconstruction, static reserve math and Q64.64 threshold probes.

| Item | Static result |
|---|---:|
| Total supply | 2,000,000 tokens |
| Curve segment capacity | 500,000 tokens / 0.001 WETH |
| Migration quote threshold | 0.0005 WETH |
| Modelled base sold at threshold | 333,333.333333334 tokens |
| Destination pool requirement | 83,333.333333334 tokens + 0.0001 WETH |
| Quote surplus after destination liquidity | 0.0004 WETH |
| Modelled base inventory remaining | 1,583,333.333333332 tokens |

**Warnings, not hidden:** Config #4's `leftoverReceiver` is the zero address, so post-migration recovery of the remaining base-token inventory is not proven. The 0.0004 WETH surplus also needs deployed-adapter recipient/retention verification. These do not make the destination pool statically underfunded, but they are not certified withdrawal paths. **Creation with Config #4 is blocked in both the UI and launch handler** while its leftover receiver is zero. The app now offers a preview-first way to register a separate immutable clone of Config #4 with the connected original Config owner wallet as `leftoverReceiver`; all other economics and curve fields are copied unchanged. The new Config must pass its own preflight before token creation.

No live Graduation `eth_call` can be performed until a real curve exists and reaches `ReadyToMigrate`. The UI therefore treats migration as a separate, simulated, user-confirmed transaction. Ordinary swaps reject partial/final fills and terminal dust.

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

Useful read-only checks:

```bash
npm run audit:sdk
npm run audit:config4
```

The full registered-Config inventory is available as `npm run audit:configs`; it is intentionally not part of every Pages build because it performs many sequential RPC reads.

The Vite base path is configured for GitHub Pages at `/giwa-pump/`.

## GIWA Sepolia walkthrough

1. Install dependencies and start the app with `npm run dev`.
2. Connect OKX Wallet and switch to GIWA Sepolia (chain ID 91342).
3. In **Prepare a safer Config**, connect the original Config #4 owner wallet, preview the clone and review the new leftover receiver, unchanged fee terms, static reserve math and estimated gas.
4. Only if the preview is correct, choose **Register safer Config** and explicitly confirm in the wallet. This registers a new immutable Config; it does not create a token.
5. Enter the new Config ID in the selected-Config preflight panel and run the check. Creation remains blocked if the leftover receiver is zero, the curve model is unsupported, or static reserve checks fail.
6. Review the fee mismatch. The cloned Config retains the 1.25% curve fee and 80% Creator share of non-protocol fees; it does not implement the preferred 1.5%.
7. Accept the displayed fee terms, enter token name, symbol and metadata URI, review the transaction plan and estimated network fee, then explicitly confirm token creation in the wallet.
8. After the receipt is parsed and verified, the app loads the created curve. The Discover section also reads recent `LaunchCreated` events from the pinned factory.
9. If the quote asset is WETH, use **Preview & wrap ETH → WETH**. Wrapping is separate from buying.
10. To trade, load a verified token/curve, choose Buy or Sell, enter the amount and click **Quote & simulate**. Review expected output, minimum output, curve fee, estimated gas and network fee.
11. If allowance is insufficient, approve only the exact amount. Quote again, then explicitly confirm the swap in your wallet.
12. Refresh Graduation status. Only when the curve reports `ReadyToMigrate` does the separate migration control become available. Review its simulation and estimated fee before confirming.
13. After migration, open **Creator & Partner recovery**, enter the curve address and preview quote-surplus and leftover-token recovery. These are read-only checks; claim/withdraw transactions require a separate explicit wallet action and receipt reconciliation.
14. Save transaction hashes and token/curve addresses. Do not repeat a transaction while its receipt status is unresolved.

## Safety

- This app targets GIWA Sepolia testnet only.
- No seed phrase, private key, API secret or wallet password belongs in this repository.
- Reads and quotes do not require a wallet signature. Writes are previewed and simulated first; the user's wallet is asked to sign only after explicit confirmation.
- Approvals are exact-amount, not unlimited.
- Final-fill/terminal-dust trades are deliberately not routed through the ordinary swap button.
- Static reserve qualification is not a live Graduation simulation or a mainnet audit.
- Config #4 cannot be used for new token creation in this app while its leftover receiver is the zero address.
- The safer Config clone is a new immutable on-chain Config; preview is read-only, registration requires a separate wallet confirmation.
- Ammora's SDK exposes Creator/Partner surplus and leftover recovery planners, but actual payout completion must be checked against the migration/claim receipt and recipient balance changes.

## References

- Builder task: https://ammora.org/builders#launchpad-builder
- SDK package: https://www.npmjs.com/package/@ammora-protocol/sdk
- Ammora launchpad guide: https://docs.ammora.org/guides/launchpad
- Ammora launchpad safety guide: https://docs.ammora.org/ai/launchpad-graduation-safety.md
- Official examples: https://github.com/AmmoraLabs/ammora-examples

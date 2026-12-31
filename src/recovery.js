import {
  AmmoraV4LaunchCurveClient,
  ammoraLaunchPoolV4Abi,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  defineChain,
  formatUnits,
  http,
  isAddress,
  parseAbi,
} from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const curveInput = document.getElementById('recoveryCurveAddress');
const surplusButton = document.getElementById('previewSurplusButton');
const leftoverButton = document.getElementById('previewLeftoverButton');
const message = document.getElementById('recoveryMessage');
const results = document.getElementById('recoveryResults');
const deployment = giwaSepoliaAutoRouteDeployment;
const launch = deployment.contracts.launch;
const chain = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});
const client = createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 0 }) });
let busy = false;

function setMessage(value, error = false) {
  message.textContent = value;
  message.dataset.state = error ? 'error' : 'info';
}
function addRow(label, value) {
  const card = document.createElement('article');
  card.className = 'integration-card';
  const heading = document.createElement('small');
  heading.textContent = label;
  const detail = document.createElement('strong');
  detail.textContent = value;
  card.append(heading, detail);
  results.append(card);
}
async function context() {
  const curve = curveInput.value.trim();
  if (!isAddress(curve)) throw new Error('Enter a valid curve address.');
  const p = window.okxwallet || window.ethereum;
  if (!p) throw new Error('Connect OKX Wallet first.');
  const accounts = await p.request({ method: 'eth_accounts' });
  if (!accounts?.length) throw new Error('Connect your Creator or Partner wallet first.');
  const walletChainId = Number.parseInt(await p.request({ method: 'eth_chainId' }), 16);
  if (walletChainId !== CHAIN_ID) throw new Error('Switch wallet to GIWA Sepolia (91342).');
  const account = accounts[0];
  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  await verifyAmmoraV4CoreAtBlock(client, {
    configRegistry: launch.configRegistry,
    launchFactory: launch.factory,
    graduationAdapter: launch.graduationAdapter,
    feePolicy: launch.feePolicy,
  }, blockNumber);
  const sdk = new AmmoraV4LaunchCurveClient(client, curve, {
    launchFactory: launch.factory,
    feePolicy: launch.feePolicy,
  });
  const state = await sdk.getStateAtBlock(blockNumber);
  if (state.status !== 3) throw new Error('Recovery preview is available only after migration (status 3). Current status: ' + state.status);
  return { curve, account, blockNumber, sdk, state };
}
async function preview(kind) {
  if (busy) return;
  busy = true;
  surplusButton.disabled = true;
  leftoverButton.disabled = true;
  results.replaceChildren();
  try {
    setMessage('Checking migrated curve and preparing a read-only recovery simulation…');
    const { curve, account, blockNumber, sdk, state } = await context();
    addRow('Curve', curve);
    addRow('Creator', state.creator);
    addRow('Partner recipient', state.partnerRecipient);
    addRow('Snapshot block', blockNumber.toString());
    if (kind === 'leftover') {
      const recipient = await client.readContract({
        address: curve,
        abi: parseAbi(['function leftoverReceiver() view returns (address)']),
        functionName: 'leftoverReceiver',
        blockNumber,
      });
      addRow('Configured leftover receiver', recipient);
      if (recipient.toLowerCase() === '0x0000000000000000000000000000000000000000') {
        throw new Error('leftoverReceiver is zero. Do not submit withdrawLeftover; create a new Config with a valid receiver.');
      }
      const plan = await sdk.planWithdrawLeftover(account);
      if (plan.transaction.to?.toLowerCase() !== curve.toLowerCase()) throw new Error('SDK leftover plan targets an unexpected contract.');
      const simulation = await client.simulateContract({
        account,
        address: curve,
        abi: ammoraLaunchPoolV4Abi,
        functionName: 'withdrawLeftover',
        blockNumber,
      });
      if (simulation.result <= 0n) throw new Error('No positive leftover balance; no payout is available.');
      const [gas, gasPrice] = await Promise.all([
        client.estimateGas({ account, ...plan.transaction }),
        client.getGasPrice(),
      ]);
      addRow('Expected token payout', simulation.result.toString() + ' raw base-token units');
      addRow('Expected recipient', recipient);
      addRow('Recovery simulation', 'Passed · no transaction sent');
      addRow('Estimated gas / network fee', gas.toString() + ' / ' + formatUnits(gas * gasPrice, 18) + ' ETH');
      addRow('Payout status', 'Not paid. Verify the successful receipt and recipient balance increase after a separately confirmed transaction.');
    } else {
      const plan = await sdk.planClaimSurplus(account);
      if (plan.transaction.to?.toLowerCase() !== curve.toLowerCase()) throw new Error('SDK surplus plan targets an unexpected contract.');
      await client.call({ account, ...plan.transaction, blockNumber });
      const [gas, gasPrice] = await Promise.all([
        client.estimateGas({ account, ...plan.transaction }),
        client.getGasPrice(),
      ]);
      addRow('Surplus claim simulation', 'Passed · no transaction sent');
      addRow('Transaction target', plan.transaction.to);
      addRow('Estimated gas / network fee', gas.toString() + ' / ' + formatUnits(gas * gasPrice, 18) + ' ETH');
      addRow('Payout status', 'Not paid. Amount and recipient must be reconciled from the successful claim receipt and balance changes.');
    }
    setMessage(kind === 'leftover'
      ? 'Leftover withdrawal preview completed. No wallet signature or transaction was requested.'
      : 'Surplus claim preview completed. No wallet signature or transaction was requested.');
  } catch (error) {
    setMessage(error?.shortMessage || error?.message || 'Recovery preview failed.', true);
  } finally {
    busy = false;
    surplusButton.disabled = false;
    leftoverButton.disabled = false;
  }
}
surplusButton?.addEventListener('click', () => preview('surplus'));
leftoverButton?.addEventListener('click', () => preview('leftover'));

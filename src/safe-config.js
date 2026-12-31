import { qualifyConfig4Graduation } from './config4-qualification.js';
import {
  assertAmmoraV4Config,
  buildCreateAmmoraV4Config,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  parseAmmoraV4ConfigCreatedReceipt,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  formatUnits,
  http,
  keccak256,
} from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const TEMPLATE_ID = 4n;
const TEMPLATE_HASH = '0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293';
const previewButton = document.getElementById('previewSafeConfigButton');
const registerButton = document.getElementById('registerSafeConfigButton');
const message = document.getElementById('safeConfigMessage');
const results = document.getElementById('safeConfigResults');
const configIdInput = document.getElementById('launchConfigId');
let previewed = null;
let pendingHash = null;

const chain = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'GIWA Explorer', url: 'https://sepolia-explorer.giwa.io' } },
});
const client = createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 0 }) });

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
function provider() { return window.okxwallet || window.ethereum || null; }
async function connectedAccount() {
  const p = provider();
  if (!p) throw new Error('OKX Wallet was not detected. Connect the original Config owner wallet.');
  const accounts = await p.request({ method: 'eth_accounts' });
  if (!accounts?.length) throw new Error('Connect the original Config owner wallet first.');
  const chainId = Number.parseInt(await p.request({ method: 'eth_chainId' }), 16);
  if (chainId !== CHAIN_ID) throw new Error('Switch the wallet to GIWA Sepolia (91342).');
  return { p, account: accounts[0] };
}
async function makePlan() {
  const { account } = await connectedAccount();
  const deployment = giwaSepoliaAutoRouteDeployment;
  if (deployment.chain.id !== CHAIN_ID || deployment.contracts.launch.protocolVersion !== 4) {
    throw new Error('SDK catalog is not GIWA Sepolia V4.');
  }
  const contracts = deployment.contracts.launch;
  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  const block = await client.getBlock({ blockNumber });
  await verifyAmmoraV4CoreAtBlock(client, {
    configRegistry: contracts.configRegistry,
    launchFactory: contracts.factory,
    graduationAdapter: contracts.graduationAdapter,
    feePolicy: contracts.feePolicy,
  }, blockNumber);
  const template = await getAmmoraV4ConfigAtBlock(client, contracts.configRegistry, TEMPLATE_ID, blockNumber);
  if (!template.enabled || template.configHash?.toLowerCase() !== TEMPLATE_HASH) {
    throw new Error('Config #4 is no longer the reviewed enabled template. Stop and inspect the Registry.');
  }
  if (template.identity.owner.toLowerCase() !== account.toLowerCase()) {
    throw new Error('Connected wallet is not Config #4 owner. Connect the original owner wallet before creating its safer clone.');
  }
  if (template.config.quoteToken.toLowerCase() !== deployment.contracts.tokens.wrappedNative.toLowerCase()) {
    throw new Error('Config #4 quote asset differs from the pinned GIWA wrapped-native token.');
  }

  // Copy every reviewed economic field and change only the leftover receiver.
  const config = { ...template.config, leftoverReceiver: account };
  assertAmmoraV4Config(config, template.segments);
  const reserve = qualifyConfig4Graduation(config, template.segments);
  if (reserve.leftoverReceiverIsZero) throw new Error('The safer Config still has a zero leftover receiver.');
  if (config.leftoverReceiver.toLowerCase() === '0x0000000000000000000000000000000000000000') {
    throw new Error('Refusing a zero leftover receiver.');
  }
  const { data } = buildCreateAmmoraV4Config(config, template.segments, account);
  const transaction = { to: contracts.configRegistry, data };
  await client.call({ account, ...transaction, blockNumber });
  const [gas, gasPrice, balance, latestNonce, pendingNonce] = await Promise.all([
    client.estimateGas({ account, ...transaction }),
    client.getGasPrice(),
    client.getBalance({ address: account }),
    client.getTransactionCount({ address: account, blockTag: 'latest' }),
    client.getTransactionCount({ address: account, blockTag: 'pending' }),
  ]);
  if (latestNonce !== pendingNonce) throw new Error('Wallet has an unresolved pending transaction. Reconcile it before registering a Config.');
  const networkFee = gas * gasPrice;
  if (balance < networkFee) throw new Error('Insufficient test ETH for the estimated Config registration gas.');
  return {
    account, config, segments: template.segments, transaction,
    blockNumber, blockHash: block.hash, gas, networkFee, reserve,
    reviewHash: keccak256(data),
  };
}

previewButton?.addEventListener('click', async () => {
  if (pendingHash) { setMessage('A Config transaction is unresolved: ' + pendingHash, true); return; }
  previewButton.disabled = true;
  registerButton.disabled = true;
  results.replaceChildren();
  previewed = null;
  try {
    setMessage('Reading Config #4 and simulating a safer Config with your wallet as leftover receiver…');
    const plan = await makePlan();
    previewed = plan;
    addRow('Template', 'Config #4 · ' + TEMPLATE_HASH.slice(0, 10) + '…');
    addRow('New Config owner', plan.account);
    addRow('Fee claimer', plan.config.partnerRecipient);
    addRow('New leftover receiver', plan.config.leftoverReceiver);
    addRow('Curve fee / Creator share', (plan.config.cliffFeeBps / 100).toFixed(2) + '% / ' + (plan.config.creatorShareOfNonProtocolBps / 100).toFixed(2) + '%');
    addRow('Quote target', formatUnits(plan.config.migrationQuoteThreshold, 18) + ' WETH');
    addRow('Static Config validation', 'Passed');
    addRow('Static Graduation reserve math', 'Passed');
    addRow('Modelled leftover token range', formatUnits(plan.reserve.leftoverBaseMinimum, plan.config.tokenDecimals) + '–' + formatUnits(plan.reserve.leftoverBaseMaximum, plan.config.tokenDecimals));
    addRow('Registration simulation', 'Passed · no transaction sent');
    addRow('Preview block', plan.blockNumber.toString());
    addRow('Review hash', plan.reviewHash);
    addRow('Estimated gas', plan.gas.toString());
    addRow('Estimated network fee', formatUnits(plan.networkFee, 18) + ' ETH');
    registerButton.disabled = false;
    setMessage('Preview passed. Review the recipient and fee terms, then choose Register safer Config to open the wallet confirmation.');
  } catch (error) {
    setMessage(error?.shortMessage || error?.message || 'Safe Config preview failed.', true);
  } finally {
    previewButton.disabled = false;
  }
});

registerButton?.addEventListener('click', async () => {
  if (!previewed || pendingHash) return;
  registerButton.disabled = true;
  previewButton.disabled = true;
  try {
    const fresh = await makePlan();
    if (fresh.account.toLowerCase() !== previewed.account.toLowerCase()
      || fresh.transaction.data !== previewed.transaction.data
      || fresh.reviewHash !== previewed.reviewHash) {
      previewed = null;
      throw new Error('The Config preview changed. Run Preview safer Config again before registering.');
    }
    const confirmed = window.confirm(
      'Register a NEW immutable GIWA Sepolia Config copied from Config #4?\n\n'
      + 'Owner: ' + fresh.account
      + '\nLeftover receiver: ' + fresh.config.leftoverReceiver
      + '\nCurve fee: ' + (fresh.config.cliffFeeBps / 100).toFixed(2) + '%'
      + '\nCreator share: ' + (fresh.config.creatorShareOfNonProtocolBps / 100).toFixed(2) + '%'
      + '\nEstimated gas: ' + fresh.gas
      + '\nEstimated network fee: ' + formatUnits(fresh.networkFee, 18) + ' ETH'
      + '\n\nOnly leftoverReceiver changes. This is a separate on-chain Config registration.'
    );
    if (!confirmed) { setMessage('Cancelled before wallet signature. No transaction was sent.'); return; }
    const { p, account } = await connectedAccount();
    const walletClient = createWalletClient({ account, chain, transport: custom(p) });
    const hash = await walletClient.sendTransaction({ account, chain, ...fresh.transaction });
    pendingHash = hash;
    setMessage('Config registration submitted: ' + hash + '. Do not resend while its receipt is unresolved.');
    const receipt = await client.waitForTransactionReceipt({
      hash, retryCount: 0, timeout: 600000, pollingInterval: 6000, confirmations: 13,
    });
    if (receipt.status !== 'success') { pendingHash = null; throw new Error('Config registration reverted: ' + hash); }
    const canonical = await client.getBlock({ blockNumber: receipt.blockNumber });
    if (canonical.hash !== receipt.blockHash) throw new Error('Config receipt block is not canonical. Keep the hash and reconcile; do not resend.');
    const created = parseAmmoraV4ConfigCreatedReceipt(receipt, giwaSepoliaAutoRouteDeployment.contracts.launch.configRegistry);
    const actual = await getAmmoraV4ConfigAtBlock(
      client, giwaSepoliaAutoRouteDeployment.contracts.launch.configRegistry, created.configId, receipt.blockNumber,
    );
    if (!actual.enabled
      || actual.configHash?.toLowerCase() !== created.configHash?.toLowerCase()
      || actual.identity.owner.toLowerCase() !== account.toLowerCase()
      || actual.config.leftoverReceiver.toLowerCase() !== account.toLowerCase()
      || actual.config.partnerRecipient.toLowerCase() !== fresh.config.partnerRecipient.toLowerCase()
      || buildCreateAmmoraV4Config(actual.config, actual.segments, account).data !== fresh.transaction.data) {
      throw new Error('New Config receipt, owner or leftover receiver did not reconcile. Keep the transaction hash; do not resend.');
    }
    pendingHash = null;
    previewed = null;
    configIdInput.value = created.configId.toString();
    window.giwaPumpSelectedConfig = { configId: created.configId.toString(), configHash: created.configHash };
    results.replaceChildren();
    addRow('New Config ID', '#' + created.configId.toString());
    addRow('New Config hash', created.configHash);
    addRow('Config owner', created.owner);
    addRow('Leftover receiver', actual.config.leftoverReceiver);
    addRow('Registration transaction', hash);
    addRow('Confirmed block', receipt.blockNumber.toString());
    setMessage('Safer Config registered and verified. Run the selected Config preflight next. No token has been created.');
  } catch (error) {
    setMessage(error?.shortMessage || error?.message || 'Config registration failed.', true);
  } finally {
    previewButton.disabled = false;
    registerButton.disabled = !previewed;
  }
});

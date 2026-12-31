import { qualifyConfig4Graduation } from './config4-qualification.js';
import {
  assertAmmoraV4Config,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  custom,
  defineChain,
  formatUnits,
  http,
  keccak256,
  parseAbi,
} from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const DEFAULT_CONFIG_ID = 4n;
const EXPECTED_CONFIG_HASH = '0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293';
const EXPECTED_WETH_RUNTIME_HASH = '0xa62eedb6ad76577d404f9030968b640d14e72bdcd6428707d0d2f0f18546c294';

function pacedHttp(url, intervalMs = 600) {
  let tail = Promise.resolve();
  let nextStart = 0;
  return (parameters) => {
    const base = http(url, { retryCount: 0 })(parameters);
    return custom({
      request: (args) => {
        const result = tail.then(async () => {
          await new Promise(resolve => setTimeout(resolve, Math.max(0, nextStart - Date.now())));
          try { return await base.request(args); }
          finally { nextStart = Date.now() + intervalMs; }
        });
        tail = result.catch(() => undefined);
        return result;
      }
    }, { retryCount: 0 })(parameters);
  };
}

const button = document.getElementById('verifyConfig4Button');
const message = document.getElementById('config4Message');
const results = document.getElementById('config4Results');
const createButton = document.getElementById('createTokenButton');
const configIdInput = document.getElementById('launchConfigId');
const acceptConfig4Terms = document.getElementById('acceptConfig4Terms');
window.giwaPumpConfig4Preflight = null;
function updateCreateAvailability() {
  if (createButton) createButton.disabled = !(window.giwaPumpConfig4Preflight?.createAllowed === true && acceptConfig4Terms?.checked);
}
acceptConfig4Terms?.addEventListener('change', updateCreateAvailability);

function showMessage(value, error = false) {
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

button?.addEventListener('click', async () => {
  button.disabled = true;
  results.replaceChildren();
  showMessage('Verifying the selected Config and GIWA deployment at a confirmed block…');
  try {
    const deployment = giwaSepoliaAutoRouteDeployment;
    if (deployment.chain.id !== CHAIN_ID || deployment.contracts.launch.protocolVersion !== 4) {
      throw new Error('SDK deployment catalog is not the expected GIWA Sepolia V4 deployment.');
    }

    const chain = defineChain({
      id: CHAIN_ID,
      name: 'GIWA Sepolia',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: [RPC_URL] } },
      blockExplorers: { default: { name: 'GIWA Explorer', url: 'https://sepolia-explorer.giwa.io' } },
    });
    const client = createPublicClient({ chain, transport: pacedHttp(RPC_URL) });
    const actualChainId = await client.getChainId();
    if (actualChainId !== CHAIN_ID) throw new Error(`RPC chain mismatch: expected ${CHAIN_ID}, received ${actualChainId}.`);

    const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
    const launch = deployment.contracts.launch;
    await verifyAmmoraV4CoreAtBlock(client, {
      configRegistry: launch.configRegistry,
      launchFactory: launch.factory,
      graduationAdapter: launch.graduationAdapter,
      feePolicy: launch.feePolicy,
    }, blockNumber);

    const configIdText = configIdInput?.value.trim() || DEFAULT_CONFIG_ID.toString();
    if (!/^\d+$/.test(configIdText) || BigInt(configIdText) <= 0n) throw new Error('Enter a positive Config ID.');
    const configId = BigInt(configIdText);
    const entry = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, configId, blockNumber);
    if (!entry.enabled) throw new Error(`Config #${configId} is disabled.`);
    if (configId === DEFAULT_CONFIG_ID && entry.configHash?.toLowerCase() !== EXPECTED_CONFIG_HASH) {
      throw new Error('Config #4 hash differs from the reviewed snapshot. Stop and inspect the Registry.');
    }
    assertAmmoraV4Config(entry.config, entry.segments);
    if (entry.config.migrationMode !== 0 || entry.segments.length !== 1) {
      throw new Error(`Config #${configId} is not a single-segment Concentrated Graduation Config supported by this app.`);
    }
    const reserve = qualifyConfig4Graduation(entry.config, entry.segments);

    const wrappedNative = deployment.contracts.tokens.wrappedNative;
    if (entry.config.quoteToken.toLowerCase() !== wrappedNative.toLowerCase()) {
      throw new Error(`Config #${configId} quote token does not match the SDK deployment wrapped-native token.`);
    }
    const wethCode = await client.getCode({ address: wrappedNative, blockNumber });
    if (!wethCode || wethCode === '0x') throw new Error('No WETH bytecode at the SDK wrapped-native address.');
    const wethRuntimeHash = keccak256(wethCode);
    if (wethRuntimeHash.toLowerCase() !== EXPECTED_WETH_RUNTIME_HASH) {
      throw new Error('WETH runtime hash does not match the reviewed GIWA auto-route pin.');
    }

    const wethAbi = parseAbi([
      'function symbol() view returns (string)',
      'function decimals() view returns (uint8)',
    ]);
    const symbol = await client.readContract({ address: wrappedNative, abi: wethAbi, functionName: 'symbol', blockNumber });
    const decimals = await client.readContract({ address: wrappedNative, abi: wethAbi, functionName: 'decimals', blockNumber });
    if (decimals !== 18) throw new Error(`Unexpected wrapped-native decimals: ${decimals}.`);

    const config = entry.config;
    addRow('SDK / deployment', `GIWA Sepolia · V4 · block ${blockNumber.toString()}`);
    addRow('Config', `#${configId} · Enabled · hash ${entry.configHash.slice(0, 10)}…`);
    addRow('Config owner', entry.identity.owner);
    addRow('Fee claimer', entry.identity.feeClaimer);
    addRow('Quote asset', `${symbol} · ${decimals} decimals · runtime verified`);
    addRow('Total supply', `${formatUnits(config.totalSupply, config.tokenDecimals)} tokens`);
    addRow('Launch fee / Creator share', `${(config.cliffFeeBps / 100).toFixed(2)}% / ${(config.creatorShareOfNonProtocolBps / 100).toFixed(2)}%`);
    addRow('Pool creation fee', config.poolCreationFee.toString());
    addRow('Migration quote target', `${formatUnits(config.migrationQuoteThreshold, decimals)} ${symbol}`);
    addRow('Migration mode / post fee', `${config.migrationMode} / ${(config.postMigrationFeeBps / 100).toFixed(2)}%`);
    addRow('SDK Config validation', 'Passed');
    addRow('Core deployment verification', 'Passed');
    addRow('WETH runtime hash', 'Matches reviewed GIWA pin');
    addRow('Static Graduation reserve math', 'Passed at the pinned threshold price');
    addRow('Modelled curve base sold', formatUnits(reserve.curveBaseSoldUpperBound, config.tokenDecimals) + ' tokens (conservative upper bound)');
    addRow('Destination liquidity requirement', formatUnits(reserve.destinationBaseRequired, config.tokenDecimals) + ' tokens + ' + formatUnits(reserve.destinationQuoteRequired, decimals) + ' ' + symbol);
    addRow('Quote reserve after migration fee', formatUnits(reserve.quoteAfterFee, decimals) + ' ' + symbol);
    addRow('Remaining quote surplus', formatUnits(reserve.quoteSurplus, decimals) + ' ' + symbol);
    addRow('Remaining base inventory', formatUnits(reserve.leftoverBaseMinimum, config.tokenDecimals) + '–' + formatUnits(reserve.leftoverBaseMaximum, config.tokenDecimals) + ' tokens');
    addRow('Leftover receiver', reserve.leftoverReceiverIsZero ? 'Zero address; post-migration withdrawal is a separate unresolved path.' : config.leftoverReceiver);
    addRow('Live migration simulation', 'Pending: no launch curve for this Config has reached ReadyToMigrate yet.');

    const hasMaterialLeftover = reserve.leftoverBaseMaximum > 0n;
    const createAllowed = reserve.leftoverReceiverIsZero !== true || !hasMaterialLeftover;
    window.giwaPumpConfig4Preflight = {
      configId: configId.toString(),
      configHash: entry.configHash,
      blockNumber: blockNumber.toString(),
      reserveStatus: reserve.status,
      createAllowed,
      createBlockedReason: createAllowed ? null : `Config #${configId} has a zero leftoverReceiver while a material base-token remainder is modelled; do not create an immutable launch until the recovery recipient is fixed in a separately reviewed Config.`,
    };
    updateCreateAvailability();
    if (!createAllowed) {
      showMessage(`Static pool reserves pass, but token creation is BLOCKED: Config #${configId} leftoverReceiver is the zero address and post-migration token recovery is not proven. Use a separately reviewed Config with a valid leftover receiver. No transaction was sent.`);
    } else {
      showMessage(`Read-only Config #${configId} and static reserve preflight passed. Live Graduation simulation remains pending until a curve exists. No wallet signature or transaction was requested.`);
    }
  } catch (error) {
    window.giwaPumpConfig4Preflight = null;
    updateCreateAvailability();
    showMessage(error?.shortMessage || error?.message || 'Config #4 preflight failed.', true);
  } finally {
    button.disabled = false;
  }
});

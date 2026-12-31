import { qualifyConfig4Graduation } from './config4-qualification.js';
import {
  assertAmmoraV4Config,
  buildCreateAmmoraV4Launch,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  parseAmmoraV4LaunchCreatedReceipt,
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
  parseAbi,
} from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const EXPECTED_WETH_RUNTIME_HASH = '0xa62eedb6ad76577d404f9030968b640d14e72bdcd6428707d0d2f0f18546c294';

const button = document.getElementById('createTokenButton');
const nameInput = document.getElementById('tokenName');
const symbolInput = document.getElementById('tokenSymbol');
const metadataInput = document.getElementById('tokenMetadataURI');
const status = document.getElementById('launchCreateMessage');
const results = document.getElementById('launchCreateResults');
const acceptConfig4Terms = document.getElementById('acceptConfig4Terms');

const chain = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'GIWA Explorer', url: 'https://sepolia-explorer.giwa.io' } },
});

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

function showMessage(value, error = false) {
  status.textContent = value;
  status.dataset.state = error ? 'error' : 'info';
}

function addResult(label, value, href) {
  const item = document.createElement('article');
  item.className = 'integration-card';
  const title = document.createElement('small');
  title.textContent = label;
  const detail = href ? document.createElement('a') : document.createElement('strong');
  detail.textContent = value;
  if (href) {
    detail.href = href;
    detail.target = '_blank';
    detail.rel = 'noopener noreferrer';
  }
  item.append(title, detail);
  results.append(item);
}

function getProvider() {
  return window.okxwallet || window.ethereum || null;
}

button?.addEventListener('click', async () => {
  button.disabled = true;
  results.replaceChildren();
  let submittedHash;

  try {
    const selectedPreflight = window.giwaPumpConfig4Preflight;
    if (!selectedPreflight?.configId || !selectedPreflight?.configHash) {
      throw new Error('Run the read-only preflight for the selected Config before creating a token.');
    }
    const selectedConfigId = BigInt(selectedPreflight.configId);
    const expectedConfigHash = selectedPreflight.configHash.toLowerCase();
    if (window.giwaPumpConfig4Preflight.createAllowed !== true) {
      throw new Error(selectedPreflight.createBlockedReason || 'Creation is blocked until the selected Config has a verified non-zero leftover receiver.');
    }
    if (!acceptConfig4Terms?.checked) throw new Error("You must explicitly accept the selected Config's actual registered fee terms before proceeding.");
    const name = nameInput.value.trim();
    const symbol = symbolInput.value.trim();
    const metadataURI = metadataInput.value.trim();
    if (!name || !symbol || !metadataURI) {
      throw new Error('Enter token name, symbol and a hosted metadata URI before continuing.');
    }
    if (!/^(https:\/\/|ipfs:\/\/)/i.test(metadataURI)) {
      throw new Error('Metadata URI must start with https:// or ipfs://.');
    }

    const provider = getProvider();
    if (!provider) throw new Error('OKX Wallet was not detected in this browser.');
    const accounts = await provider.request({ method: 'eth_accounts' });
    if (!accounts?.length) throw new Error('Connect OKX Wallet before creating a token.');
    const account = accounts[0];
    const walletChainId = Number.parseInt(await provider.request({ method: 'eth_chainId' }), 16);
    if (walletChainId !== CHAIN_ID) throw new Error('Switch OKX Wallet to GIWA Sepolia before continuing.');

    showMessage(`Checking Config #${selectedConfigId}, deployment, WETH and transaction simulation…`);
    const client = createPublicClient({ chain, transport: pacedHttp(RPC_URL) });
    const actualChainId = await client.getChainId();
    if (actualChainId !== CHAIN_ID) throw new Error(`RPC chain mismatch: ${actualChainId}`);

    const deployment = giwaSepoliaAutoRouteDeployment;
    if (deployment.chain.id !== CHAIN_ID || deployment.contracts.launch.protocolVersion !== 4) {
      throw new Error('SDK catalog is not the reviewed GIWA Sepolia V4 deployment.');
    }
    const contracts = deployment.contracts.launch;
    const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
    await verifyAmmoraV4CoreAtBlock(client, {
      configRegistry: contracts.configRegistry,
      launchFactory: contracts.factory,
      graduationAdapter: contracts.graduationAdapter,
      feePolicy: contracts.feePolicy,
    }, blockNumber);

    const entry = await getAmmoraV4ConfigAtBlock(client, contracts.configRegistry, selectedConfigId, blockNumber);
    if (!entry.enabled) throw new Error(`Config #${selectedConfigId} is disabled.`);
    if (entry.configHash?.toLowerCase() !== expectedConfigHash) {
      throw new Error(`Config #${selectedConfigId} hash changed since preflight. Stop and review the Registry state.`);
    }
    assertAmmoraV4Config(entry.config, entry.segments);
    const reserveQualification = qualifyConfig4Graduation(entry.config, entry.segments);

    const wrappedNative = deployment.contracts.tokens.wrappedNative;
    if (entry.config.quoteToken.toLowerCase() !== wrappedNative.toLowerCase()) {
      throw new Error(`Config #${selectedConfigId} quote asset does not match the SDK wrapped-native token.`);
    }
    const wethCode = await client.getCode({ address: wrappedNative, blockNumber });
    if (!wethCode || wethCode === '0x' || keccak256(wethCode).toLowerCase() !== EXPECTED_WETH_RUNTIME_HASH) {
      throw new Error('WETH runtime code does not match the reviewed GIWA pin.');
    }
    const tokenAbi = parseAbi([
      'function symbol() view returns (string)',
      'function decimals() view returns (uint8)',
    ]);
    const [quoteSymbol, quoteDecimals] = await Promise.all([
      client.readContract({ address: wrappedNative, abi: tokenAbi, functionName: 'symbol', blockNumber }),
      client.readContract({ address: wrappedNative, abi: tokenAbi, functionName: 'decimals', blockNumber }),
    ]);
    if (quoteSymbol !== 'WETH' || quoteDecimals !== 18) {
      throw new Error('Wrapped-native token metadata differs from the reviewed WETH asset.');
    }

    const tokenDecimals = entry.config.tokenDecimals;
    const transaction = buildCreateAmmoraV4Launch({
      name,
      symbol,
      metadataURI,
      creatorMetadataURI: metadataURI,
      tokenDecimals,
    }, selectedConfigId, entry.config.poolCreationFee);

    const txValue = transaction.value ?? 0n;
    const [balance, latestNonce, pendingNonce] = await Promise.all([
      client.getBalance({ address: account, blockNumber }),
      client.getTransactionCount({ address: account, blockTag: 'latest' }),
      client.getTransactionCount({ address: account, blockTag: 'pending' }),
    ]);
    if (latestNonce !== pendingNonce) {
      throw new Error('This wallet has a pending transaction. Reconcile it before creating a token.');
    }
    await client.call({
      account,
      to: contracts.factory,
      data: transaction.data,
      value: txValue,
      blockNumber,
    });
    const [estimatedGas, gasPrice] = await Promise.all([
      client.estimateGas({ account, to: contracts.factory, data: transaction.data, value: txValue }),
      client.getGasPrice(),
    ]);
    const estimatedNetworkFee = estimatedGas * gasPrice;
    if (balance < txValue + estimatedNetworkFee) {
      throw new Error('Wallet balance cannot cover the configured creation fee plus estimated gas.');
    }

    const feeEth = formatUnits(txValue, 18);
    const networkFeeEth = formatUnits(estimatedNetworkFee, 18);
    addResult('Static reserve qualification', reserveQualification.status);
    addResult('Actual curve fee / creator share',
      (entry.config.cliffFeeBps / 100).toFixed(2) + '% / ' +
      (entry.config.creatorShareOfNonProtocolBps / 100).toFixed(2) + '%');
    addResult('Destination pool requirement',
      formatUnits(reserveQualification.destinationBaseRequired, tokenDecimals) + ' base + ' +
      formatUnits(reserveQualification.destinationQuoteRequired, 18) + ' WETH');
    addResult('Remaining base inventory',
      formatUnits(reserveQualification.leftoverBaseMinimum, tokenDecimals) + '–' +
      formatUnits(reserveQualification.leftoverBaseMaximum, tokenDecimals) +
      ' tokens; leftover receiver: ' + entry.config.leftoverReceiver);
    const confirmed = window.confirm(
      'Create token on GIWA Sepolia?\n\nName: ' + name +
      '\nSymbol: ' + symbol + '\nConfig: #' + selectedConfigId + '\nDecimals: ' + tokenDecimals +
      '\nActual curve fee: ' + (entry.config.cliffFeeBps / 100).toFixed(2) + '%' +
      '\nCreator share of non-protocol fees: ' + (entry.config.creatorShareOfNonProtocolBps / 100).toFixed(2) + '%' +
      '\nPool creation fee: ' + feeEth + ' ETH' +
      '\nEstimated gas: ' + estimatedGas +
      '\nEstimated network fee: ' + networkFeeEth + ' ETH' +
      '\n\nStatic reserve math passed; live migration simulation remains pending until this curve reaches ReadyToMigrate.' +
      '\nNo first buy is included.'
    );
    if (!confirmed) {
      showMessage('Cancelled before wallet signature. No transaction was sent.');
      return;
    }

    showMessage('Simulation passed. Waiting for your wallet confirmation…');
    const walletClient = createWalletClient({ account, chain, transport: custom(provider) });
    const hash = await walletClient.sendTransaction({
      account,
      chain,
      to: contracts.factory,
      data: transaction.data,
      value: txValue,
      nonce: pendingNonce,
    });
    submittedHash = hash;
    addResult('Submitted transaction', hash, `https://sepolia-explorer.giwa.io/tx/${hash}`);
    showMessage(`Transaction submitted: ${hash}. Waiting for confirmation…`);

    const receipt = await client.waitForTransactionReceipt({
      hash,
      retryCount: 0,
      timeout: 600_000,
      pollingInterval: 6_000,
      confirmations: 13,
    });
    if (receipt.status !== 'success') { submittedHash = null; throw new Error(`Launch transaction reverted: ${hash}`); }
    const canonical = await client.getBlock({ blockNumber: receipt.blockNumber });
    if (canonical.hash !== receipt.blockHash) throw new Error('Receipt block is not canonical. Do not resend; reconcile this transaction.');

    const created = parseAmmoraV4LaunchCreatedReceipt(receipt, contracts.factory);
    const [confirmedConfig, tokenCode, curveCode] = await Promise.all([
      getAmmoraV4ConfigAtBlock(client, contracts.configRegistry, selectedConfigId, receipt.blockNumber),
      client.getCode({ address: created.token, blockNumber: receipt.blockNumber }),
      client.getCode({ address: created.curve, blockNumber: receipt.blockNumber }),
    ]);
    if (created.configId !== selectedConfigId
      || created.configHash?.toLowerCase() !== expectedConfigHash
      || confirmedConfig.configHash?.toLowerCase() !== expectedConfigHash
      || !tokenCode || tokenCode === '0x'
      || !curveCode || curveCode === '0x') {
      throw new Error('Receipt, Config hash, token and curve did not reconcile. Do not retry or resend.');
    }

    addResult('Token address', created.token, `https://sepolia-explorer.giwa.io/address/${created.token}`);
    addResult('Bonding curve', created.curve, `https://sepolia-explorer.giwa.io/address/${created.curve}`);
    addResult('Transaction', hash, `https://sepolia-explorer.giwa.io/tx/${hash}`);
    addResult('Confirmed block', receipt.blockNumber.toString());
    addResult('Creator', created.creator);
    showMessage(`Token and bonding curve created under Config #${selectedConfigId} and verified from the confirmed receipt.`);
    submittedHash = null;
    window.dispatchEvent(new CustomEvent('giwa-pump-launch-created', { detail: { token: created.token, curve: created.curve } }));
  } catch (error) {
    if (submittedHash) {
      showMessage(`Transaction was already submitted: ${submittedHash}. Do NOT submit again. Check the explorer and reconcile its receipt before retrying. Details: ${error?.shortMessage || error?.message || 'confirmation unavailable'}`, true);
    } else {
      showMessage(error?.shortMessage || error?.message || 'Token creation failed before submission. Check the wallet and network.', true);
    }
  } finally {
    button.disabled = Boolean(submittedHash) || !(window.giwaPumpConfig4Preflight && acceptConfig4Terms?.checked);
  }
});

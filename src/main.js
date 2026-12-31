import '../app.js';

import {
  giwaSepoliaAutoRouteDeployment
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  defineChain,
  formatEther,
  http
} from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const DATA_API_URL = 'https://ammora-giwa-sepolia-data.fly.dev';
const walletButton = document.getElementById('walletButton');
const integrationPanel = document.getElementById('ammoraIntegration');
const walletState = document.getElementById('walletState');
const deploymentState = document.getElementById('deploymentState');
const balanceState = document.getElementById('balanceState');
const registryState = document.getElementById('registryState');
const factoryState = document.getElementById('factoryState');
const refreshButton = document.getElementById('verifyDeployment');
const statusLine = document.getElementById('integrationMessage');

const giwaSepolia = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: {
    default: { name: 'GIWA Explorer', url: 'https://sepolia-explorer.giwa.io' }
  },
  testnet: true
});

const publicClient = createPublicClient({
  chain: giwaSepolia,
  transport: http(RPC_URL)
});

function getProvider() {
  // Prefer the explicit OKX injection when it is available.
  return window.okxwallet || window.ethereum || null;
}

function shortAddress(address) {
  return address ? `${address.slice(0, 6)}…${address.slice(-4)}` : 'Not connected';
}

function setMessage(message, isError = false) {
  statusLine.textContent = message;
  statusLine.dataset.state = isError ? 'error' : 'info';
}

async function switchToGiwa(provider) {
  const chainHex = '0x' + CHAIN_ID.toString(16);
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: chainHex }]
    });
  } catch (error) {
    if (error?.code !== 4902) throw error;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: chainHex,
        chainName: 'GIWA Sepolia',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [RPC_URL],
        blockExplorerUrls: ['https://sepolia-explorer.giwa.io']
      }]
    });
  }
}

async function updateWalletState() {
  const provider = getProvider();
  if (!provider) {
    walletState.textContent = 'No EVM wallet detected';
    walletButton.textContent = 'Connect wallet';
    return null;
  }
  const accounts = await provider.request({ method: 'eth_accounts' });
  if (!accounts?.length) {
    walletState.textContent = 'Not connected';
    walletButton.textContent = 'Connect wallet';
    return null;
  }
  const chainHex = await provider.request({ method: 'eth_chainId' });
  const chainId = Number.parseInt(chainHex, 16);
  walletState.textContent = `${shortAddress(accounts[0])} · ${chainId === CHAIN_ID ? 'GIWA Sepolia' : 'Wrong network'}`;
  walletButton.textContent = shortAddress(accounts[0]);
  walletButton.dataset.connected = 'true';
  return { account: accounts[0], chainId };
}

async function connectWallet() {
  const provider = getProvider();
  if (!provider) {
    setMessage('OKX Wallet was not detected. Open this site in the browser where the OKX extension is enabled.', true);
    return;
  }
  try {
    const accounts = await provider.request({ method: 'eth_requestAccounts' });
    if (!accounts?.length) throw new Error('No account was returned by the wallet.');
    await switchToGiwa(provider);
    await updateWalletState();
    await refreshReadOnlyStatus(accounts[0]);
    setMessage('Wallet connected. The checks below are read-only; no transaction has been sent.');
  } catch (error) {
    setMessage(error?.shortMessage || error?.message || 'Wallet connection was cancelled.', true);
  }
}

async function refreshReadOnlyStatus(account) {
  refreshButton.disabled = true;
  deploymentState.textContent = 'Checking GIWA Sepolia…';
  registryState.textContent = 'Checking…';
  factoryState.textContent = 'Checking…';
  balanceState.textContent = 'Checking…';
  try {
    const deployment = giwaSepoliaAutoRouteDeployment;
    if (deployment.chain.id !== CHAIN_ID) {
      throw new Error(`SDK catalog chain mismatch: ${deployment.chain.id}`);
    }
    const { configRegistry, factory } = deployment.contracts.launch;
    const [blockNumber, registryCode, factoryCode, balance] = await Promise.all([
      publicClient.getBlockNumber(),
      publicClient.getCode({ address: configRegistry }),
      publicClient.getCode({ address: factory }),
      account ? publicClient.getBalance({ address: account }) : Promise.resolve(null)
    ]);

    if (!registryCode || registryCode === '0x') throw new Error('No bytecode found at the SDK Config Registry address.');
    if (!factoryCode || factoryCode === '0x') throw new Error('No bytecode found at the SDK Launch Factory address.');

    deploymentState.textContent = `SDK catalog loaded · Chain ${deployment.chain.id} · Block ${blockNumber.toString()}`;
    registryState.textContent = configRegistry;
    factoryState.textContent = factory;
    balanceState.textContent = balance === null ? 'Connect wallet to read balance' : `${formatEther(balance)} ETH`;
    integrationPanel.dataset.state = 'success';
  } catch (error) {
    deploymentState.textContent = 'Deployment check failed';
    registryState.textContent = 'Not verified';
    factoryState.textContent = 'Not verified';
    balanceState.textContent = 'Unavailable';
    integrationPanel.dataset.state = 'error';
    setMessage(error?.shortMessage || error?.message || 'Could not verify the SDK deployment.', true);
  } finally {
    refreshButton.disabled = false;
  }
}

walletButton.addEventListener('click', connectWallet);
refreshButton.addEventListener('click', async () => {
  try {
    const wallet = await updateWalletState();
    await refreshReadOnlyStatus(wallet?.account);
    if (integrationPanel.dataset.state === 'success') {
      setMessage('SDK deployment and on-chain bytecode checks completed. No transaction was sent.');
    }
  } catch (error) {
    setMessage(error?.message || 'Read-only check failed.', true);
  }
});

const provider = getProvider();
if (provider?.on) {
  provider.on('accountsChanged', () => updateWalletState().catch(() => {}));
  provider.on('chainChanged', () => updateWalletState().catch(() => {}));
}

(async () => {
  try {
    await updateWalletState();
    await refreshReadOnlyStatus(null);
    setMessage('Read-only SDK check ready. Connect OKX Wallet to also read its test ETH balance.');
  } catch (error) {
    setMessage(error?.message || 'The SDK read-only check could not start.', true);
  }
})();

import '../app.js';
import './configs.js';
import './safe-config.js';
import './config4-preflight.js';
import './launch.js';
import './markets.js';
import './recovery.js';
// Keep wallet connection independent from third-party SDK loading.
// A failed SDK import must never prevent the Connect Wallet handler from being registered.
const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const walletButton = document.getElementById('walletButton');
const integrationPanel = document.getElementById('ammoraIntegration');
const walletState = document.getElementById('walletState');
const deploymentState = document.getElementById('deploymentState');
const balanceState = document.getElementById('balanceState');
const registryState = document.getElementById('registryState');
const factoryState = document.getElementById('factoryState');
const refreshButton = document.getElementById('verifyDeployment');
const statusLine = document.getElementById('integrationMessage');

let sdkDeploymentPromise;

function getProvider() {
  return window.okxwallet || window.ethereum || null;
}

function shortAddress(address) {
  return address ? `${address.slice(0, 6)}…${address.slice(-4)}` : 'Not connected';
}

function formatEther(hexValue) {
  const value = BigInt(hexValue);
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function setMessage(message, isError = false) {
  statusLine.textContent = message;
  statusLine.dataset.state = isError ? 'error' : 'info';
}

async function rpc(method, params = []) {
  const response = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  if (!response.ok) throw new Error(`GIWA RPC HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || `GIWA RPC error: ${method}`);
  return payload.result;
}

async function loadSdkDeployment() {
  sdkDeploymentPromise ??= import('@ammora-protocol/sdk').then((sdk) => {
    const deployment = sdk.giwaSepoliaAutoRouteDeployment;
    if (!deployment) {
      throw new Error('SDK 0.4.4 does not export giwaSepoliaAutoRouteDeployment.');
    }
    if (deployment.chain?.id !== CHAIN_ID) {
      throw new Error(`SDK catalog chain mismatch: ${deployment.chain?.id ?? 'unknown'}`);
    }
    return deployment;
  });
  return sdkDeploymentPromise;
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
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: chainHex }]
    });
  }
}

async function updateWalletState() {
  const provider = getProvider();
  if (!provider) {
    walletState.textContent = 'No EVM wallet detected';
    walletButton.textContent = 'Connect wallet';
    walletButton.dataset.connected = 'false';
    return null;
  }

  const accounts = await provider.request({ method: 'eth_accounts' });
  if (!accounts?.length) {
    walletState.textContent = 'Not connected';
    walletButton.textContent = 'Connect wallet';
    walletButton.dataset.connected = 'false';
    return null;
  }

  const chainHex = await provider.request({ method: 'eth_chainId' });
  const chainId = Number.parseInt(chainHex, 16);
  walletState.textContent = `${shortAddress(accounts[0])} · ${chainId === CHAIN_ID ? 'GIWA Sepolia' : 'Wrong network'}`;
  walletButton.textContent = shortAddress(accounts[0]);
  walletButton.dataset.connected = 'true';
  return { account: accounts[0], chainId };
}

async function refreshReadOnlyStatus(account) {
  refreshButton.disabled = true;
  balanceState.textContent = account ? 'Checking…' : 'Connect wallet to read balance';
  deploymentState.textContent = 'Checking GIWA Sepolia…';

  try {
    const tasks = [rpc('eth_blockNumber')];
    if (account) tasks.push(rpc('eth_getBalance', [account, 'latest']));
    const results = await Promise.all(tasks);
    const blockNumber = BigInt(results[0]).toString();
    balanceState.textContent = account ? `${formatEther(results[1])} ETH` : 'Connect wallet to read balance';

    try {
      const deployment = await loadSdkDeployment();
      const { configRegistry, factory } = deployment.contracts.launch;
      const [registryCode, factoryCode] = await Promise.all([
        rpc('eth_getCode', [configRegistry, 'latest']),
        rpc('eth_getCode', [factory, 'latest'])
      ]);
      if (!registryCode || registryCode === '0x') throw new Error('No bytecode found at the SDK Config Registry address.');
      if (!factoryCode || factoryCode === '0x') throw new Error('No bytecode found at the SDK Launch Factory address.');

      deploymentState.textContent = `SDK catalog loaded · Chain ${deployment.chain.id} · Block ${blockNumber}`;
      registryState.textContent = configRegistry;
      factoryState.textContent = factory;
      integrationPanel.dataset.state = 'success';
    } catch (sdkError) {
      deploymentState.textContent = 'SDK catalog unavailable';
      registryState.textContent = 'Not verified';
      factoryState.textContent = 'Not verified';
      integrationPanel.dataset.state = 'warning';
      setMessage(`Wallet connection is independent of the SDK. SDK check: ${sdkError?.message || 'could not load'}`, true);
    }
  } catch (error) {
    deploymentState.textContent = 'GIWA RPC check failed';
    if (!account) balanceState.textContent = 'Unavailable';
    integrationPanel.dataset.state = 'error';
    setMessage(error?.message || 'Could not read GIWA Sepolia.', true);
  } finally {
    refreshButton.disabled = false;
  }
}

async function connectWallet() {
  const provider = getProvider();
  if (!provider) {
    setMessage('OKX Wallet was not detected. Open this site in the browser where the OKX extension is enabled.', true);
    return;
  }

  walletButton.disabled = true;
  try {
    const accounts = await provider.request({ method: 'eth_requestAccounts' });
    if (!accounts?.length) throw new Error('Wallet did not return an account.');
    await switchToGiwa(provider);
    const wallet = await updateWalletState();
    await refreshReadOnlyStatus(wallet?.account || accounts[0]);
    setMessage('Wallet connected on GIWA Sepolia. Read-only checks only; no transaction was sent.');
  } catch (error) {
    setMessage(error?.shortMessage || error?.message || 'Wallet connection was cancelled.', true);
  } finally {
    walletButton.disabled = false;
  }
}

walletButton.addEventListener('click', connectWallet);
refreshButton.addEventListener('click', async () => {
  try {
    const wallet = await updateWalletState();
    await refreshReadOnlyStatus(wallet?.account);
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
    const wallet = await updateWalletState();
    await refreshReadOnlyStatus(wallet?.account);
    if (!wallet) setMessage('Ready. Connect OKX Wallet to continue; no transaction will be sent.');
  } catch (error) {
    setMessage(error?.message || 'The wallet status check could not start.', true);
  }
})();

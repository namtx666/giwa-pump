import { createPublicClient, custom, defineChain, http } from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const MAX_CONFIGS_PER_LOAD = 16;

// Serialize SDK eth_call requests to avoid overloading the public RPC.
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
const button = document.getElementById('loadConfigsButton');
const message = document.getElementById('configsMessage');
const results = document.getElementById('configsResults');

const chain = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'GIWA Explorer', url: 'https://sepolia-explorer.giwa.io' } }
});

function showMessage(value, error = false) {
  message.textContent = value;
  message.dataset.state = error ? 'error' : 'info';
}

function toDisplayJson(value) {
  return JSON.stringify(value, (_key, item) => (
    typeof item === 'bigint' ? item.toString() : item
  ), 2);
}

function addConfigCard(entry, blockNumber) {
  const card = document.createElement('article');
  card.className = 'integration-card config-detail-card';

  const heading = document.createElement('small');
  heading.textContent = `CONFIG #${entry.configId.toString()}`;

  const status = document.createElement('strong');
  status.textContent = entry.enabled ? 'Enabled' : 'Disabled';
  status.dataset.state = entry.enabled ? 'success' : 'warning';

  const summary = document.createElement('small');
  summary.textContent = [
    `Segments: ${Array.isArray(entry.segments) ? entry.segments.length : 'not returned'}`,
    `Quote threshold (raw): ${String(entry.config?.migrationQuoteThreshold ?? 'not returned')}`,
    `Owner: ${entry.identity?.owner ?? 'not returned'}`,
    `Snapshot block: ${blockNumber.toString()}`
  ].join(' · ');

  const details = document.createElement('details');
  details.className = 'config-json-details';
  const toggle = document.createElement('summary');
  toggle.textContent = 'View every Config field';
  const pre = document.createElement('pre');
  pre.className = 'config-json';
  pre.textContent = toDisplayJson({
    configId: entry.configId,
    enabled: entry.enabled,
    configHash: entry.configHash ?? null,
    identity: entry.identity ?? null,
    config: entry.config ?? null,
    segments: entry.segments ?? []
  });
  details.append(toggle, pre);
  card.append(heading, status, summary, details);
  results.append(card);
}

button?.addEventListener('click', async () => {
  button.disabled = true;
  results.replaceChildren();
  showMessage('Reading all Config fields from the Registry…');
  try {
    const sdk = await import('@ammora-protocol/sdk');
    const { getAmmoraV4NextConfigId, getAmmoraV4ConfigAtBlock, giwaSepoliaAutoRouteDeployment } = sdk;
    if (typeof getAmmoraV4NextConfigId !== 'function' || typeof getAmmoraV4ConfigAtBlock !== 'function') {
      throw new Error('The installed SDK does not expose the required V4 Config read functions.');
    }
    const deployment = giwaSepoliaAutoRouteDeployment;
    if (!deployment || deployment.chain?.id !== CHAIN_ID) {
      throw new Error('The SDK deployment catalog is not the GIWA Sepolia deployment.');
    }

    const registry = deployment.contracts.launch.configRegistry;
    const client = createPublicClient({ chain, transport: pacedHttp(RPC_URL) });
    const blockNumber = await client.getBlockNumber();
    const nextId = await getAmmoraV4NextConfigId(client, registry, blockNumber);
    const count = Number(nextId > 1n ? nextId - 1n : 0n);

    const loadCount = Math.min(count, MAX_CONFIGS_PER_LOAD);

    showMessage(`Registry reports ${count} Config(s). Loading the first ${loadCount} at block ${blockNumber.toString()}…`);
    for (let id = 1; id <= loadCount; id += 1) {
      const entry = await getAmmoraV4ConfigAtBlock(client, registry, BigInt(id), blockNumber);
      addConfigCard(entry, blockNumber);
      if (id < loadCount) await new Promise(resolve => setTimeout(resolve, 1000));
    }

    showMessage(count
      ? `Read all returned fields for Configs 1–${loadCount} of ${count} registered at block ${blockNumber.toString()}. Read-only; no wallet signature or transaction.`
      : 'The Registry returned no Configs. No transaction was sent.');
  } catch (error) {
    showMessage(error?.shortMessage || error?.message || 'Could not read the Config Registry.', true);
  } finally {
    button.disabled = false;
  }
});

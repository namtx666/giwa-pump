import { createPublicClient, defineChain, http } from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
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

function addCard(label, value, detail) {
  const card = document.createElement('div');
  card.className = 'integration-card';
  const heading = document.createElement('small');
  heading.textContent = label;
  const strong = document.createElement('strong');
  strong.textContent = value;
  const note = document.createElement('small');
  note.textContent = detail;
  card.append(heading, strong, note);
  results.append(card);
}

button?.addEventListener('click', async () => {
  button.disabled = true;
  results.replaceChildren();
  showMessage('Reading Config Registry…');
  try {
    const [{ getAmmoraV4NextConfigId, getAmmoraV4ConfigAtBlock, giwaSepoliaAutoRouteDeployment }, { number: _unused }] = await Promise.all([
      import('@ammora-protocol/sdk'),
      Promise.resolve({ number: 0n })
    ]);
    if (typeof getAmmoraV4NextConfigId !== 'function' || typeof getAmmoraV4ConfigAtBlock !== 'function') {
      throw new Error('The installed SDK does not expose the documented V4 Config read functions.');
    }
    const deployment = giwaSepoliaAutoRouteDeployment;
    if (!deployment || deployment.chain?.id !== CHAIN_ID) {
      throw new Error('The SDK deployment catalog is not the GIWA Sepolia deployment.');
    }
    const registry = deployment.contracts.launch.configRegistry;
    const client = createPublicClient({ chain, transport: http(RPC_URL) });
    const blockNumber = await client.getBlockNumber();
    const nextId = await getAmmoraV4NextConfigId(client, registry, blockNumber);
    const count = Number(nextId > 17n ? 16n : nextId > 0n ? nextId - 1n : 0n);
    showMessage(`Registry read at block ${blockNumber.toString()}; loading ${count} Config(s)…`);
    for (let i = 1; i <= count; i += 1) {
      const entry = await getAmmoraV4ConfigAtBlock(client, registry, BigInt(i), blockNumber);
      addCard(
        `CONFIG #${entry.configId.toString()}`,
        entry.enabled ? 'Enabled' : 'Disabled',
        `Segments: ${entry.segments.length} · Quote threshold: ${String(entry.config.migrationQuoteThreshold)} · Owner: ${entry.identity.owner}`
      );
      if (i < count) await new Promise(resolve => setTimeout(resolve, 350));
    }
    if (count === 0) {
      showMessage('The Registry returned no Configs on this deployment. No transaction was sent.');
    } else {
      showMessage(`Read ${count} registered Config(s) at block ${blockNumber.toString()}. Read-only; no wallet signature or transaction.`);
    }
  } catch (error) {
    showMessage(error?.shortMessage || error?.message || 'Could not read the Config Registry.', true);
  } finally {
    button.disabled = false;
  }
});

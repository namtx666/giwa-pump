import {
  getAmmoraV4NextConfigId,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import { createPublicClient, custom, http } from 'viem';

const chain = giwaSepoliaAutoRouteDeployment.chain;
function pacedHttp(url, intervalMs = 1600) {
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
const client = createPublicClient({ chain, transport: pacedHttp('https://sepolia-rpc.giwa.io') });
if (await client.getChainId() !== 91342) throw new Error('RPC is not GIWA Sepolia');
const contracts = giwaSepoliaAutoRouteDeployment.contracts.launch;
const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
await verifyAmmoraV4CoreAtBlock(client, {
  configRegistry: contracts.configRegistry,
  launchFactory: contracts.factory,
  graduationAdapter: contracts.graduationAdapter,
  feePolicy: contracts.feePolicy,
}, blockNumber);
const nextId = await getAmmoraV4NextConfigId(client, contracts.configRegistry, blockNumber);
const count = Number(nextId > 1n ? nextId - 1n : 0n);
const selectedIds = new Set([1, 4, 5, 6, 10, 11]);
for (let id = Math.max(1, count - 7); id <= count; id += 1) selectedIds.add(id);
const rows = [];
for (const id of [...selectedIds].filter(id => id <= count).sort((a, b) => a - b)) {
  const entry = await getAmmoraV4ConfigAtBlock(client, contracts.configRegistry, BigInt(id), blockNumber);
  const c = entry.config;
  rows.push({
    id,
    enabled: entry.enabled,
    hash: entry.configHash,
    owner: entry.identity?.owner,
    feeClaimer: entry.identity?.feeClaimer,
    cliffFeeBps: c.cliffFeeBps,
    creatorShareOfNonProtocolBps: c.creatorShareOfNonProtocolBps,
    totalSupply: c.totalSupply?.toString(),
    tokenDecimals: c.tokenDecimals,
    quoteToken: c.quoteToken,
    migrationQuoteThreshold: c.migrationQuoteThreshold?.toString(),
    migrationBaseThreshold: c.migrationBaseThreshold?.toString(),
    migrationMode: c.migrationMode,
    postMigrationFeeBps: c.postMigrationFeeBps,
    postMigrationLiquidity: c.postMigrationLiquidity?.toString(),
    postMigrationSqrtMinPrice: c.postMigrationSqrtMinPrice?.toString(),
    postMigrationSqrtMaxPrice: c.postMigrationSqrtMaxPrice?.toString(),
    lockedBaseVesting: c.lockedBaseVesting,
    liquidityDistribution: c.liquidityDistribution,
    partnerRecipient: c.partnerRecipient,
    leftoverReceiver: c.leftoverReceiver,
    segmentCount: entry.segments?.length ?? 0,
  });
}
console.log(JSON.stringify({ chainId: 91342, blockNumber: blockNumber.toString(), registry: contracts.configRegistry, nextId: nextId.toString(), count, configs: rows }, (_key, value) => typeof value === 'bigint' ? value.toString() : value, 2));

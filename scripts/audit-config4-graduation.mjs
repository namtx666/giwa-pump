import {
  AmmoraV4MigrationMode,
  assertAmmoraV4Config,
  buildSingleSegmentCurve,
  concentratedDepositQuote,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  formatUnits,
  http,
  keccak256,
} from 'viem';

const CHAIN_ID = 91342;
const CONFIG_ID = 4n;
const EXPECTED_CONFIG_HASH = '0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293';
const EXPECTED_WETH_RUNTIME_HASH = '0xa62eedb6ad76577d404f9030968b640d14e72bdcd6428707d0d2f0f18546c294';
const RPC_URL = 'https://sepolia-rpc.giwa.io';

function fail(message) {
  throw new Error(`Config #4 Graduation audit blocked: ${message}`);
}

function same(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}

function asJson(value) {
  return JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item, 2);
}

const deployment = giwaSepoliaAutoRouteDeployment;
if (deployment.chain.id !== CHAIN_ID || deployment.contracts.launch.protocolVersion !== 4) {
  fail('SDK catalog is not GIWA Sepolia V4.');
}

const client = createPublicClient({ chain: deployment.chain, transport: http(RPC_URL, { retryCount: 0 }) });
if (await client.getChainId() !== CHAIN_ID) fail('RPC chain ID mismatch.');

const contracts = deployment.contracts.launch;
const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
await verifyAmmoraV4CoreAtBlock(client, {
  configRegistry: contracts.configRegistry,
  launchFactory: contracts.factory,
  graduationAdapter: contracts.graduationAdapter,
  feePolicy: contracts.feePolicy,
}, blockNumber);

const entry = await getAmmoraV4ConfigAtBlock(client, contracts.configRegistry, CONFIG_ID, blockNumber);
if (!entry.enabled) fail('Config #4 is disabled.');
if (!same(entry.configHash, EXPECTED_CONFIG_HASH)) fail(`Config hash changed: ${entry.configHash}`);
if (entry.config.migrationMode !== AmmoraV4MigrationMode.Concentrated) fail('Config #4 is not Concentrated mode.');
if (entry.config.quoteToken.toLowerCase() !== deployment.contracts.tokens.wrappedNative.toLowerCase()) {
  fail('Config quote token does not match the pinned wrapped-native token.');
}

const weth = deployment.contracts.tokens.wrappedNative;
const wethCode = await client.getCode({ address: weth, blockNumber });
if (!wethCode || wethCode === '0x' || !same(keccak256(wethCode), EXPECTED_WETH_RUNTIME_HASH)) {
  fail('WETH runtime code hash does not match the reviewed pin.');
}

assertAmmoraV4Config(entry.config, entry.segments);
if (entry.segments.length !== 1) fail(`Expected the reviewed single-segment curve; received ${entry.segments.length} segments.`);

const config = entry.config;
const segment = entry.segments[0];
const vesting = config.lockedBaseVesting;
const lockedBase = vesting.cliffUnlockAmount
  + vesting.amountPerPeriod * BigInt(vesting.numberOfPeriods);
const quoteFee = config.migrationQuoteThreshold * BigInt(config.migrationQuoteFeeBps) / 10_000n;
const quoteAfterFee = config.migrationQuoteThreshold - quoteFee;
if (quoteAfterFee <= 0n) fail('Migration quote reserve is fully consumed by the configured fee.');

const range = {
  sqrtPriceX64: segment.upperSqrtPrice,
  sqrtMinPriceX64: segment.lowerSqrtPrice,
  sqrtMaxPriceX64: segment.upperSqrtPrice * 2n,
};
const fullThresholdDeposit = concentratedDepositQuote(range, { quoteAmount: quoteAfterFee });
const estimatedQuoteForConfiguredLiquidity = quoteAfterFee * config.postMigrationLiquidity / fullThresholdDeposit.liquidity;
let destination = null;
for (let offset = -4n; offset <= 4n; offset += 1n) {
  const candidateQuote = estimatedQuoteForConfiguredLiquidity + offset;
  if (candidateQuote <= 0n) continue;
  const candidate = concentratedDepositQuote(range, { quoteAmount: candidateQuote });
  if (candidate.liquidity === config.postMigrationLiquidity) {
    destination = candidate;
    break;
  }
}
if (!destination) {
  console.error(asJson({
    mismatch: 'could not reproduce configured concentrated liquidity from a raw quote amount',
    configuredPostMigrationLiquidity: config.postMigrationLiquidity,
    fullThresholdDeposit,
    estimatedQuoteForConfiguredLiquidity,
    config,
    segments: entry.segments,
  }));
  fail('The exact quote/base amounts for Config postMigrationLiquidity could not be reproduced.');
}
const quoteSurplus = quoteAfterFee - destination.quoteAmount;
if (quoteSurplus < 0n) fail('Post-fee quote reserve is below the destination pool quote requirement.');
if (config.postMigrationSqrtMinPrice !== range.sqrtMinPriceX64
  || config.postMigrationSqrtMaxPrice !== range.sqrtMaxPriceX64) {
  fail('Config destination price range does not match the reviewed single-segment-derived range.');
}
if (config.migrationBaseThreshold !== 0n && config.migrationBaseThreshold !== destination.baseAmount) {
  fail('Explicit migrationBaseThreshold does not equal the calculated destination base amount.');
}

// Recover the exact curve sale allocation by inverting the SDK's own builder
// against the on-chain segment upper price, then require every segment field to match.
let low = 1n;
let high = config.totalSupply;
let saleAllocation = null;
for (let iteration = 0; low <= high && iteration < 128; iteration += 1) {
  const candidateSupply = (low + high) >> 1n;
  let candidate;
  try {
    candidate = buildSingleSegmentCurve(config.startSqrtPrice, candidateSupply, config.migrationQuoteThreshold)[0];
  } catch {
    low = candidateSupply + 1n;
    continue;
  }
  if (!candidate) {
    low = candidateSupply + 1n;
  } else if (candidate.upperSqrtPrice < segment.upperSqrtPrice) {
    low = candidateSupply + 1n;
  } else {
    if (candidate.upperSqrtPrice === segment.upperSqrtPrice
      && candidate.lowerSqrtPrice === segment.lowerSqrtPrice
      && candidate.liquidity === segment.liquidity) {
      saleAllocation = candidateSupply;
      break;
    }
    high = candidateSupply - 1n;
  }
}
if (saleAllocation === null) {
  console.error(asJson({ mismatch: 'could not invert the SDK curve builder to the on-chain segment', segment, totalSupply: config.totalSupply }));
  fail('The exact curve sale allocation could not be recovered from the on-chain segment.');
}
const leftoverBase = config.totalSupply - saleAllocation - destination.baseAmount - lockedBase;
if (leftoverBase < 0n) fail('Curve sale, destination LP and locked vesting exceed total supply.');
if (leftoverBase > 0n && /^0x0{40}$/i.test(config.leftoverReceiver)) {
  console.error(asJson({
    mismatch: 'nonzero leftover base inventory has a zero-address receiver',
    totalSupplyRaw: config.totalSupply,
    curveSaleAllocationRaw: saleAllocation,
    destinationBaseRaw: destination.baseAmount,
    lockedVestingRaw: lockedBase,
    leftoverBaseRaw: leftoverBase,
    leftoverReceiver: config.leftoverReceiver,
  }));
  fail('Config leaves base-token inventory after curve, LP and vesting allocations but config.leftoverReceiver is the zero address. Confirm the contract handling before launch.');
}

const boundaryMath = [-1n, 0n, 1n].map((delta) => {
  const candidateThreshold = config.migrationQuoteThreshold + delta;
  const candidateCurve = buildSingleSegmentCurve(config.startSqrtPrice, saleAllocation, candidateThreshold);
  if (candidateCurve.length !== 1 || candidateCurve[0].liquidity <= 0n) {
    fail(`SDK curve math failed for threshold delta ${delta.toString()} raw units.`);
  }
  return {
    thresholdDeltaRaw: delta.toString(),
    thresholdRaw: candidateThreshold.toString(),
    upperSqrtPriceX64: candidateCurve[0].upperSqrtPrice.toString(),
    liquidity: candidateCurve[0].liquidity.toString(),
  };
});
if (BigInt(boundaryMath[0].upperSqrtPriceX64) > BigInt(boundaryMath[1].upperSqrtPriceX64)
  || BigInt(boundaryMath[1].upperSqrtPriceX64) > BigInt(boundaryMath[2].upperSqrtPriceX64)) {
  fail('SDK curve boundary math is not monotonic at threshold -1 / exact / +1 raw units.');
}

const [quoteSymbol, quoteDecimals] = await Promise.all([
  client.readContract({ address: weth, abi: [{ type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }], functionName: 'symbol', blockNumber }),
  client.readContract({ address: weth, abi: [{ type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] }], functionName: 'decimals', blockNumber }),
]);
if (quoteSymbol !== 'WETH' || quoteDecimals !== 18) fail('Pinned quote token metadata is not WETH/18.');

const report = {
  status: 'static_config_and_reserve_math_passed',
  blockNumber: blockNumber.toString(),
  configId: CONFIG_ID.toString(),
  configHash: entry.configHash,
  quote: {
    symbol: quoteSymbol,
    decimals: quoteDecimals,
    thresholdRaw: config.migrationQuoteThreshold.toString(),
    thresholdWeth: formatUnits(config.migrationQuoteThreshold, quoteDecimals),
    feeBps: config.migrationQuoteFeeBps,
    feeRaw: quoteFee.toString(),
    reserveAfterFeeRaw: quoteAfterFee.toString(),
    destinationQuoteRequiredRaw: destination.quoteAmount.toString(),
    surplusRaw: quoteSurplus.toString(),
  },
  base: {
    totalSupplyRaw: config.totalSupply.toString(),
    saleAllocationRaw: saleAllocation.toString(),
    saleAllocationTokens: formatUnits(saleAllocation, config.tokenDecimals),
    destinationRequiredRaw: destination.baseAmount.toString(),
    destinationRequiredTokens: formatUnits(destination.baseAmount, config.tokenDecimals),
    lockedVestingRaw: lockedBase.toString(),
    lockedVestingTokens: formatUnits(lockedBase, config.tokenDecimals),
    migrationBaseThresholdRaw: config.migrationBaseThreshold.toString(),
    lockedVestingRaw: lockedBase.toString(),
    leftoverBaseRaw: leftoverBase.toString(),
    leftoverReceiver: config.leftoverReceiver,
    totalReconciledRaw: (saleAllocation + destination.baseAmount + lockedBase + leftoverBase).toString(),
  },
  curve: {
    lowerSqrtPriceX64: segment.lowerSqrtPrice.toString(),
    upperSqrtPriceX64: segment.upperSqrtPrice.toString(),
    liquidity: segment.liquidity.toString(),
    rebuiltExactly: true,
  },
  sdkBoundaryMathOnly: { tested: true, cases: boundaryMath },
  destination: {
    sqrtMinPriceX64: config.postMigrationSqrtMinPrice.toString(),
    sqrtMaxPriceX64: config.postMigrationSqrtMaxPrice.toString(),
    liquidity: config.postMigrationLiquidity.toString(),
    calculatedLiquidityMatches: true,
    fullThresholdLiquidity: fullThresholdDeposit.liquidity.toString(),
    quoteAllocatedToPoolRaw: destination.quoteAmount.toString(),
  },
  limits: [
    'This is a read-only, block-pinned Config and static reserve calculation.',
    'It does not simulate migration against a live launch curve: Config #4 has no token/curve launch receipt yet.',
    'Adjacent threshold probes exercise SDK curve math only; they are not deployed-adapter boundary tests.',
    'It does not certify the deployed Graduation adapter at a real terminal-fill state.',
  ],
};
console.log(asJson(report));

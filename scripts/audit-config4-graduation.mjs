import {
  AmmoraV4MigrationMode,
  assertAmmoraV4Config,
  buildSingleSegmentCurve,
  concentratedAmountsForLiquidity,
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

// Recover the maximum curve sale capacity from both endpoints of the exact on-chain segment.
const curveStart = {
  sqrtPriceX64: segment.lowerSqrtPrice,
  sqrtMinPriceX64: segment.lowerSqrtPrice,
  sqrtMaxPriceX64: segment.upperSqrtPrice,
};
const curveEnd = {
  sqrtPriceX64: segment.upperSqrtPrice,
  sqrtMinPriceX64: segment.lowerSqrtPrice,
  sqrtMaxPriceX64: segment.upperSqrtPrice,
};
const curveBaseCapacity = concentratedAmountsForLiquidity(curveStart, segment.liquidity, false).baseAmount;
const curveQuoteCapacity = concentratedAmountsForLiquidity(curveEnd, segment.liquidity, true).quoteAmount;
if (curveBaseCapacity <= 0n || curveQuoteCapacity <= 0n) fail('Curve segment has no positive base or quote capacity.');
if (config.migrationQuoteThreshold > curveQuoteCapacity) {
  fail('Migration quote threshold exceeds the full curve segment quote capacity.');
}
const rebuiltCurve = buildSingleSegmentCurve(config.startSqrtPrice, curveBaseCapacity, curveQuoteCapacity);
if (rebuiltCurve.length !== 1
  || rebuiltCurve[0].lowerSqrtPrice !== segment.lowerSqrtPrice
  || rebuiltCurve[0].upperSqrtPrice !== segment.upperSqrtPrice
  || rebuiltCurve[0].liquidity !== segment.liquidity) {
  console.error(asJson({ curveBaseCapacity, curveQuoteCapacity, rebuiltCurve, segment }));
  fail('SDK curve builder does not reproduce the on-chain segment from its endpoint-derived capacity.');
}

// Find the adjacent Q64.64 prices bracketing the exact quote threshold.
let sqrtLow = segment.lowerSqrtPrice;
let sqrtHigh = segment.upperSqrtPrice;
while (sqrtLow <= sqrtHigh) {
  const mid = (sqrtLow + sqrtHigh) >> 1n;
  const amounts = concentratedAmountsForLiquidity({
    sqrtPriceX64: mid,
    sqrtMinPriceX64: segment.lowerSqrtPrice,
    sqrtMaxPriceX64: segment.upperSqrtPrice,
  }, segment.liquidity, false);
  if (amounts.quoteAmount <= config.migrationQuoteThreshold) sqrtLow = mid + 1n;
  else sqrtHigh = mid - 1n;
}
const sqrtBelowThreshold = sqrtHigh;
const sqrtAboveThreshold = sqrtLow;
const belowThresholdAmounts = concentratedAmountsForLiquidity({
  sqrtPriceX64: sqrtBelowThreshold,
  sqrtMinPriceX64: segment.lowerSqrtPrice,
  sqrtMaxPriceX64: segment.upperSqrtPrice,
}, segment.liquidity, false);
const aboveThresholdAmounts = concentratedAmountsForLiquidity({
  sqrtPriceX64: sqrtAboveThreshold,
  sqrtMinPriceX64: segment.lowerSqrtPrice,
  sqrtMaxPriceX64: segment.upperSqrtPrice,
}, segment.liquidity, false);
if (belowThresholdAmounts.quoteAmount > config.migrationQuoteThreshold
  || aboveThresholdAmounts.quoteAmount <= config.migrationQuoteThreshold) {
  fail('Could not bracket the quote threshold with adjacent Q64.64 prices.');
}
const curveBaseSoldLowerBound = curveBaseCapacity - belowThresholdAmounts.baseAmount;
const curveBaseSoldUpperBound = curveBaseCapacity - aboveThresholdAmounts.baseAmount;
function priceForQuoteThreshold(targetQuote) {
  let low = segment.lowerSqrtPrice;
  let high = segment.upperSqrtPrice;
  while (low <= high) {
    const mid = (low + high) >> 1n;
    const amounts = concentratedAmountsForLiquidity({
      sqrtPriceX64: mid,
      sqrtMinPriceX64: segment.lowerSqrtPrice,
      sqrtMaxPriceX64: segment.upperSqrtPrice,
    }, segment.liquidity, false);
    if (amounts.quoteAmount < targetQuote) low = mid + 1n;
    else high = mid - 1n;
  }
  if (low > segment.upperSqrtPrice) fail(`Quote target ${targetQuote.toString()} is beyond the curve segment.`);
  const amounts = concentratedAmountsForLiquidity({
    sqrtPriceX64: low,
    sqrtMinPriceX64: segment.lowerSqrtPrice,
    sqrtMaxPriceX64: segment.upperSqrtPrice,
  }, segment.liquidity, false);
  return { sqrtPriceX64: low, baseRemaining: amounts.baseAmount, quoteAtPrice: amounts.quoteAmount };
}
const boundaryMath = [-1n, 0n, 1n].map((delta) => {
  const target = config.migrationQuoteThreshold + delta;
  const result = priceForQuoteThreshold(target);
  return {
    thresholdDeltaRaw: delta.toString(),
    targetQuoteRaw: target.toString(),
    sqrtPriceX64: result.sqrtPriceX64.toString(),
    quoteAtPriceRaw: result.quoteAtPrice.toString(),
    baseRemainingRaw: result.baseRemaining.toString(),
  };
});
if (BigInt(boundaryMath[0].sqrtPriceX64) > BigInt(boundaryMath[1].sqrtPriceX64)
  || BigInt(boundaryMath[1].sqrtPriceX64) > BigInt(boundaryMath[2].sqrtPriceX64)) {
  fail('SDK Q64.64 price mapping is not monotonic at threshold -1 / exact / +1 raw units.');
}

const thresholdPrice = priceForQuoteThreshold(config.migrationQuoteThreshold);
const range = {
  sqrtPriceX64: thresholdPrice.sqrtPriceX64,
  sqrtMinPriceX64: config.postMigrationSqrtMinPrice,
  sqrtMaxPriceX64: config.postMigrationSqrtMaxPrice,
};
if (range.sqrtPriceX64 < range.sqrtMinPriceX64 || range.sqrtPriceX64 > range.sqrtMaxPriceX64) {
  fail('The modelled graduation price falls outside the configured destination pool range.');
}
const destination = concentratedAmountsForLiquidity(range, config.postMigrationLiquidity, true);
const quoteSurplus = quoteAfterFee - destination.quoteAmount;
if (quoteSurplus < 0n) fail('Post-fee quote reserve is below the configured destination pool quote requirement.');
const leftoverBaseMinimum = config.totalSupply - curveBaseSoldUpperBound - destination.baseAmount - lockedBase;
const leftoverBaseMaximum = config.totalSupply - curveBaseSoldLowerBound - destination.baseAmount - lockedBase;
if (leftoverBaseMinimum < 0n || leftoverBaseMaximum < leftoverBaseMinimum) {
  fail('Modelled curve sale, destination LP and locked vesting exceed total supply.');
}
if (config.migrationBaseThreshold !== 0n && config.migrationBaseThreshold !== destination.baseAmount) {
  fail('Explicit migrationBaseThreshold does not equal the calculated destination base amount.');
}

const [quoteSymbol, quoteDecimals] = await Promise.all([
  client.readContract({ address: weth, abi: [{ type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }], functionName: 'symbol', blockNumber }),
  client.readContract({ address: weth, abi: [{ type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] }], functionName: 'decimals', blockNumber }),
]);
if (quoteSymbol !== 'WETH' || quoteDecimals !== 18) fail('Pinned quote token metadata is not WETH/18.');

const report = {
  status: 'static_config_and_reserve_math_passed',
  warnings: [
    ...(/^0x0{40}$/i.test(config.leftoverReceiver) && leftoverBaseMinimum > 0n ? ['leftoverReceiver is zero; post-migration leftover-token recovery is not proven.'] : []),
    ...(quoteSurplus > 0n ? ['Quote surplus remains after destination liquidity; its final recipient/retention path requires deployed-adapter verification.'] : []),
  ],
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
    surplusNote: 'Quote remaining after the configured destination liquidity; surplus claim/retention is a separate post-migration path and is not required to fund this pool.',
  },
  base: {
    totalSupplyRaw: config.totalSupply.toString(),
    curveBaseCapacityRaw: curveBaseCapacity.toString(),
    curveBaseCapacityTokens: formatUnits(curveBaseCapacity, config.tokenDecimals),
    modelledBaseSoldLowerBoundRaw: curveBaseSoldLowerBound.toString(),
    modelledBaseSoldUpperBoundRaw: curveBaseSoldUpperBound.toString(),
    leftoverBaseMinimumRaw: leftoverBaseMinimum.toString(),
    leftoverBaseMaximumRaw: leftoverBaseMaximum.toString(),
    destinationRequiredRaw: destination.baseAmount.toString(),
    destinationRequiredTokens: formatUnits(destination.baseAmount, config.tokenDecimals),
    destinationSqrtPriceAtGraduationX64: range.sqrtPriceX64.toString(),
    leftoverReceiver: config.leftoverReceiver,
    leftoverReceiverNote: /^0x0{40}$/i.test(config.leftoverReceiver) ? 'Zero address; post-migration leftover withdrawal is a separate unresolved path, not a Graduation reserve failure.' : 'Configured nonzero receiver.',
    lockedVestingRaw: lockedBase.toString(),
    lockedVestingTokens: formatUnits(lockedBase, config.tokenDecimals),
    migrationBaseThresholdRaw: config.migrationBaseThreshold.toString(),
    creatorPermanentLockedBps: config.liquidityDistribution.creatorPermanentLockedBps,
    totalReconciledAtMinLeftoverRaw: (curveBaseSoldUpperBound + destination.baseAmount + lockedBase + leftoverBaseMinimum).toString(),
    totalReconciledAtMaxLeftoverRaw: (curveBaseSoldLowerBound + destination.baseAmount + lockedBase + leftoverBaseMaximum).toString(),
  },
  curve: {
    lowerSqrtPriceX64: segment.lowerSqrtPrice.toString(),
    upperSqrtPriceX64: segment.upperSqrtPrice.toString(),
    liquidity: segment.liquidity.toString(),
    rebuiltExactly: true,
    fullCurveBaseCapacityRaw: curveBaseCapacity.toString(),
    fullCurveQuoteCapacityRaw: curveQuoteCapacity.toString(),
    quoteThresholdFractionBps: (config.migrationQuoteThreshold * 10_000n / curveQuoteCapacity).toString(),
    sqrtBelowQuoteThresholdX64: sqrtBelowThreshold.toString(),
    sqrtAboveQuoteThresholdX64: sqrtAboveThreshold.toString(),
    quoteAtSqrtBelowRaw: belowThresholdAmounts.quoteAmount.toString(),
    quoteAtSqrtAboveRaw: aboveThresholdAmounts.quoteAmount.toString(),
    modelledBaseSoldLowerBoundRaw: curveBaseSoldLowerBound.toString(),
    modelledBaseSoldUpperBoundRaw: curveBaseSoldUpperBound.toString(),
  },
  sdkBoundaryMathOnly: { tested: true, cases: boundaryMath },
  destination: {
    sqrtMinPriceX64: config.postMigrationSqrtMinPrice.toString(),
    sqrtMaxPriceX64: config.postMigrationSqrtMaxPrice.toString(),
    liquidity: config.postMigrationLiquidity.toString(),
    calculatedLiquidityMatches: true,
    quoteAllocatedToPoolRaw: destination.quoteAmount.toString(),
  },
  limits: [
    'This is a read-only, block-pinned Config and static reserve calculation.',
    'It does not simulate migration against a live launch curve: Config #4 has no token/curve launch receipt yet.',
    'Adjacent threshold probes exercise SDK Q64.64 price math only; they are not deployed-adapter boundary tests.',
    'The base sold at the quote threshold is an SDK math model from the configured segment, not a live terminal-fill receipt.',
    'It does not certify the deployed Graduation adapter at a real terminal-fill state.',
  ],
};
console.log(asJson(report));

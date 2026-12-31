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

const range = {
  sqrtPriceX64: segment.upperSqrtPrice,
  sqrtMinPriceX64: segment.lowerSqrtPrice,
  sqrtMaxPriceX64: segment.upperSqrtPrice * 2n,
};
const destination = concentratedAmountsForLiquidity(range, config.postMigrationLiquidity, true);
const quoteSurplus = quoteAfterFee - destination.quoteAmount;
if (quoteSurplus < 0n) fail('Post-fee quote reserve is below the configured destination pool quote requirement.');
if (config.postMigrationSqrtMinPrice !== range.sqrtMinPriceX64
  || config.postMigrationSqrtMaxPrice !== range.sqrtMaxPriceX64) {
  fail('Config destination price range does not match the reviewed single-segment-derived range.');
}
if (config.migrationBaseThreshold !== 0n && config.migrationBaseThreshold !== destination.baseAmount) {
  fail('Explicit migrationBaseThreshold does not equal the calculated destination base amount.');
}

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

const q64 = 1n << 64n;
const sqrtPriceAtQuoteThreshold = segment.lowerSqrtPrice
  + config.migrationQuoteThreshold * q64 / segment.liquidity;
if (sqrtPriceAtQuoteThreshold > segment.upperSqrtPrice) fail('Quote threshold maps beyond the end of the curve segment.');
const atThreshold = concentratedAmountsForLiquidity({
  sqrtPriceX64: sqrtPriceAtQuoteThreshold,
  sqrtMinPriceX64: segment.lowerSqrtPrice,
  sqrtMaxPriceX64: segment.upperSqrtPrice,
}, segment.liquidity, false);
if (atThreshold.quoteAmount !== config.migrationQuoteThreshold) {
  fail('The Q64.64 threshold price does not reproduce the exact configured quote threshold.');
}
const curveBaseSoldAtThreshold = curveBaseCapacity - atThreshold.baseAmount;
const leftoverBase = config.totalSupply - curveBaseSoldAtThreshold - destination.baseAmount - lockedBase;
if (leftoverBase < 0n) fail('Modelled curve sale, destination LP and locked vesting exceed total supply.');

const boundaryMath = [-1n, 0n, 1n].map((delta) => {
  const candidateThreshold = config.migrationQuoteThreshold + delta;
  const candidateCurve = buildSingleSegmentCurve(config.startSqrtPrice, curveBaseCapacity, candidateThreshold);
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

const leftoverBlocked = leftoverBase > 0n && /^0x0{40}$/i.test(config.leftoverReceiver);
const report = {
  status: leftoverBlocked ? 'blocked_unqualified' : 'static_config_and_reserve_math_passed',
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
    curveBaseCapacityRaw: curveBaseCapacity.toString(),
    curveBaseCapacityTokens: formatUnits(curveBaseCapacity, config.tokenDecimals),
    modelledBaseSoldAtQuoteThresholdRaw: curveBaseSoldAtThreshold.toString(),
    modelledBaseSoldAtQuoteThresholdTokens: formatUnits(curveBaseSoldAtThreshold, config.tokenDecimals),
    modelledBaseRemainingAtThresholdRaw: atThreshold.baseAmount.toString(),
    leftoverBaseRaw: leftoverBase.toString(),
    leftoverReceiver: config.leftoverReceiver,
    destinationRequiredRaw: destination.baseAmount.toString(),
    destinationRequiredTokens: formatUnits(destination.baseAmount, config.tokenDecimals),
    lockedVestingRaw: lockedBase.toString(),
    lockedVestingTokens: formatUnits(lockedBase, config.tokenDecimals),
    migrationBaseThresholdRaw: config.migrationBaseThreshold.toString(),
    creatorPermanentLockedBps: config.liquidityDistribution.creatorPermanentLockedBps,
    totalReconciledRaw: (curveBaseSoldAtThreshold + destination.baseAmount + lockedBase + leftoverBase).toString(),
  },
  curve: {
    lowerSqrtPriceX64: segment.lowerSqrtPrice.toString(),
    upperSqrtPriceX64: segment.upperSqrtPrice.toString(),
    liquidity: segment.liquidity.toString(),
    rebuiltExactly: true,
    fullCurveBaseCapacityRaw: curveBaseCapacity.toString(),
    fullCurveQuoteCapacityRaw: curveQuoteCapacity.toString(),
    quoteThresholdFractionBps: (config.migrationQuoteThreshold * 10_000n / curveQuoteCapacity).toString(),
    sqrtPriceAtQuoteThresholdX64: sqrtPriceAtQuoteThreshold.toString(),
    modelledBaseSoldAtQuoteThresholdRaw: curveBaseSoldAtThreshold.toString(),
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
    'Adjacent threshold probes exercise SDK curve math only; they are not deployed-adapter boundary tests.',
    'The base sold at the quote threshold is an SDK math model from the configured segment, not a live terminal-fill receipt.',
    'It does not certify the deployed Graduation adapter at a real terminal-fill state.',
  ],
};
console.log(asJson(report));
if (leftoverBlocked) {
  fail('Config leaves base-token inventory after the modelled graduation fill but config.leftoverReceiver is the zero address. Confirm the contract handling before launch.');
}

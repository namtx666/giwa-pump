import {
  buildSingleSegmentCurve,
  concentratedAmountsForLiquidity,
} from '@ammora-protocol/sdk';

function fail(message) {
  throw new Error('Config #4 reserve qualification failed: ' + message);
}

export function qualifyConfig4Graduation(config, segments) {
  if (!Array.isArray(segments) || segments.length !== 1) fail('Expected exactly one reviewed curve segment.');
  const segment = segments[0];
  const vesting = config.lockedBaseVesting;
  const lockedBase = vesting.cliffUnlockAmount + vesting.amountPerPeriod * BigInt(vesting.numberOfPeriods);
  const quoteFee = config.migrationQuoteThreshold * BigInt(config.migrationQuoteFeeBps) / 10000n;
  const quoteAfterFee = config.migrationQuoteThreshold - quoteFee;
  if (quoteAfterFee <= 0n) fail('Migration quote reserve is consumed by the configured fee.');

  const startAmounts = concentratedAmountsForLiquidity({
    sqrtPriceX64: segment.lowerSqrtPrice,
    sqrtMinPriceX64: segment.lowerSqrtPrice,
    sqrtMaxPriceX64: segment.upperSqrtPrice,
  }, segment.liquidity, false);
  const endAmounts = concentratedAmountsForLiquidity({
    sqrtPriceX64: segment.upperSqrtPrice,
    sqrtMinPriceX64: segment.lowerSqrtPrice,
    sqrtMaxPriceX64: segment.upperSqrtPrice,
  }, segment.liquidity, true);
  const curveBaseCapacity = startAmounts.baseAmount;
  const curveQuoteCapacity = endAmounts.quoteAmount;
  if (curveBaseCapacity <= 0n || curveQuoteCapacity <= 0n) fail('Curve segment has no positive base/quote capacity.');
  if (config.migrationQuoteThreshold > curveQuoteCapacity) fail('Migration quote threshold exceeds curve quote capacity.');

  const rebuilt = buildSingleSegmentCurve(config.startSqrtPrice, curveBaseCapacity, curveQuoteCapacity);
  if (rebuilt.length !== 1 || rebuilt[0].lowerSqrtPrice !== segment.lowerSqrtPrice
    || rebuilt[0].upperSqrtPrice !== segment.upperSqrtPrice || rebuilt[0].liquidity !== segment.liquidity) {
    fail('SDK cannot reproduce the on-chain single-segment curve from its endpoint capacities.');
  }

  function priceForQuoteThreshold(targetQuote) {
    let low = segment.lowerSqrtPrice, high = segment.upperSqrtPrice;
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
    if (low > segment.upperSqrtPrice) fail('Quote target is beyond the curve segment.');
    const amounts = concentratedAmountsForLiquidity({
      sqrtPriceX64: low,
      sqrtMinPriceX64: segment.lowerSqrtPrice,
      sqrtMaxPriceX64: segment.upperSqrtPrice,
    }, segment.liquidity, false);
    return { sqrtPriceX64: low, baseRemaining: amounts.baseAmount, quoteAtPrice: amounts.quoteAmount };
  }

  const below = priceForQuoteThreshold(config.migrationQuoteThreshold - 1n);
  const exact = priceForQuoteThreshold(config.migrationQuoteThreshold);
  const above = priceForQuoteThreshold(config.migrationQuoteThreshold + 1n);
  if (below.sqrtPriceX64 > exact.sqrtPriceX64 || exact.sqrtPriceX64 > above.sqrtPriceX64) {
    fail('Q64.64 threshold price mapping is not monotonic at -1 / exact / +1 raw units.');
  }
  const curveBaseSoldLowerBound = curveBaseCapacity - below.baseRemaining;
  const curveBaseSoldUpperBound = curveBaseCapacity - above.baseRemaining;

  const range = {
    sqrtPriceX64: exact.sqrtPriceX64,
    sqrtMinPriceX64: config.postMigrationSqrtMinPrice,
    sqrtMaxPriceX64: config.postMigrationSqrtMaxPrice,
  };
  if (range.sqrtPriceX64 < range.sqrtMinPriceX64 || range.sqrtPriceX64 > range.sqrtMaxPriceX64) {
    fail('Modelled graduation price is outside the destination pool range.');
  }
  const destination = concentratedAmountsForLiquidity(range, config.postMigrationLiquidity, true);
  const quoteSurplus = quoteAfterFee - destination.quoteAmount;
  if (quoteSurplus < 0n) fail('Post-fee quote reserve is below the destination pool quote requirement.');
  if (config.migrationBaseThreshold !== 0n && config.migrationBaseThreshold !== destination.baseAmount) {
    fail('Explicit migrationBaseThreshold does not match the derived destination base amount.');
  }

  const leftoverBaseMinimum = config.totalSupply - curveBaseSoldUpperBound - destination.baseAmount - lockedBase;
  const leftoverBaseMaximum = config.totalSupply - curveBaseSoldLowerBound - destination.baseAmount - lockedBase;
  if (leftoverBaseMinimum < 0n || leftoverBaseMaximum < leftoverBaseMinimum) {
    fail('Total supply is insufficient for curve sales, destination LP and locked vesting.');
  }

  return {
    status: 'static_config_and_reserve_math_passed',
    curveBaseCapacity,
    curveQuoteCapacity,
    curveBaseSoldLowerBound,
    curveBaseSoldUpperBound,
    destinationBaseRequired: destination.baseAmount,
    destinationQuoteRequired: destination.quoteAmount,
    quoteAfterFee,
    quoteFee,
    quoteSurplus,
    lockedBase,
    leftoverBaseMinimum,
    leftoverBaseMaximum,
    thresholdSqrtPriceX64: exact.sqrtPriceX64,
    thresholdPriceQuoteRaw: exact.quoteAtPrice,
    boundaryMath: [
      { delta: -1n, ...below },
      { delta: 0n, ...exact },
      { delta: 1n, ...above },
    ],
    leftoverReceiverIsZero: /^0x0{40}$/i.test(config.leftoverReceiver),
    note: 'Static reserve math only. Live migration eth_call and post-migration leftover withdrawal remain separate checks.',
  };
}

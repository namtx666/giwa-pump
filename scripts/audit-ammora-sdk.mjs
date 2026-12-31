import { readFile } from 'node:fs/promises';

const packageJsonUrl = new URL('../node_modules/@ammora-protocol/sdk/package.json', import.meta.url);
const packageJson = JSON.parse(await readFile(packageJsonUrl, 'utf8'));
if (packageJson.version !== '0.4.4') {
  throw new Error(`Expected @ammora-protocol/sdk 0.4.4, found ${packageJson.version}`);
}

const sdk = await import('@ammora-protocol/sdk');
const requiredFunctions = [
  'assertAmmoraV4Config',
  'buildSingleSegmentCurve',
  'concentratedAmountsForLiquidity',
  'concentratedDepositQuote',
  'buildCreateAmmoraV4Launch',
  'getAmmoraV4ConfigAtBlock',
  'parseAmmoraV4LaunchCreatedReceipt',
  'resolveAmmoraFinalizedHead',
  'verifyAmmoraV4CoreAtBlock',
];
for (const name of requiredFunctions) {
  if (typeof sdk[name] !== 'function') {
    throw new Error(`SDK 0.4.4 is missing required function export: ${name}`);
  }
}
if (!sdk.AmmoraV4MigrationMode || typeof sdk.AmmoraV4MigrationMode.Concentrated !== 'number') {
  throw new Error('SDK 0.4.4 is missing the V4 Concentrated migration mode enum.');
}
if (!sdk.giwaSepoliaAutoRoute || !sdk.giwaSepoliaAutoRouteDeployment) {
  throw new Error('SDK 0.4.4 is missing the GIWA Sepolia auto-route deployment catalog.');
}
console.log('Ammora SDK audit passed: exact version 0.4.4 and required launch, curve-budget, concentrated-liquidity and deployment exports are present.');
const mathPackage = JSON.parse(await readFile(new URL('../node_modules/@ammora-protocol/math/package.json', import.meta.url), 'utf8'));
console.log('Ammora math package version:', mathPackage.version);
console.log('concentratedAmountsForLiquidity signature:', sdk.concentratedAmountsForLiquidity.toString().slice(0, 1800));
console.log('Concentrated math exports:', Object.keys(sdk).filter(name => /concentrated|liquidity.*amount|amount.*liquidity/i.test(name)).sort().join(', '));
console.log('This check validates package identity and exports only; it does not qualify Graduation reserve math.');

import { readFile } from 'node:fs/promises';
import { createPublicClient, http } from 'viem';

const packageJsonUrl = new URL('../node_modules/@ammora-protocol/sdk/package.json', import.meta.url);
const packageJson = JSON.parse(await readFile(packageJsonUrl, 'utf8'));
if (packageJson.version !== '0.4.4') {
  throw new Error(`Expected @ammora-protocol/sdk 0.4.4, found ${packageJson.version}`);
}

const sdk = await import('@ammora-protocol/sdk');
const requiredFunctions = [
  'getAmmoraV4NextConfigId',
  'buildCreateAmmoraV4Config',
  'parseAmmoraV4ConfigCreatedReceipt',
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
if (typeof sdk.AmmoraV4LaunchCurveClient !== 'function') {
  throw new Error('SDK 0.4.4 is missing AmmoraV4LaunchCurveClient.');
}
const probeClient = createPublicClient({
  chain: sdk.giwaSepoliaAutoRouteDeployment.chain,
  transport: http('https://sepolia-rpc.giwa.io', { retryCount: 0 }),
});
const probeAddress = '0x0000000000000000000000000000000000000001';
const curveClientProbe = new sdk.AmmoraV4LaunchCurveClient(probeClient, probeAddress, {
  launchFactory: probeAddress,
  feePolicy: probeAddress,
});
const verifiedCurveMethods = ['getStateAtBlock', 'quoteExactInputAtBlock', 'planSwapExactInput', 'getMigrationProgressAtBlock', 'planMigrateAtBlock', 'planClaimSurplus', 'planWithdrawLeftover'];
for (const method of verifiedCurveMethods) {
  if (typeof curveClientProbe[method] !== 'function') {
    throw new Error(`SDK 0.4.4 is missing curve client method: ${method}`);
  }
}
console.log('AmmoraV4LaunchCurveClient methods verified:', verifiedCurveMethods.join(', '));
console.log('Creator/Partner recovery planners verified: planClaimSurplus and planWithdrawLeftover.');
if (!Array.isArray(sdk.ammoraLaunchFactoryV4Abi) || !Array.isArray(sdk.ammoraLaunchPoolV4Abi)) {
  throw new Error('SDK 0.4.4 is missing the GIWA V4 factory or curve ABI.');
}
if (!sdk.ammoraLaunchFactoryV4Abi.some(item => item.type === 'event' && item.name === 'LaunchCreated')) {
  throw new Error('SDK factory ABI is missing LaunchCreated for live market discovery.');
}
const factoryFunctions = new Set(sdk.ammoraLaunchFactoryV4Abi.filter(item => item.type === 'function').map(item => item.name));
const curveFunctions = new Set(sdk.ammoraLaunchPoolV4Abi.filter(item => item.type === 'function').map(item => item.name));
for (const name of ['tokenForCurve', 'curveForToken']) {
  if (!factoryFunctions.has(name)) throw new Error(`SDK factory ABI is missing ${name}`);
}
for (const name of ['swapExactInput', 'migrate', 'withdrawLeftover']) {
  if (!curveFunctions.has(name)) throw new Error(`SDK curve ABI is missing ${name}`);
}
const swapFunction = sdk.ammoraLaunchPoolV4Abi.find(item => item.type === 'function' && item.name === 'swapExactInput');
console.log('swapExactInput ABI inputs:', swapFunction.inputs.map(input => input.name + ':' + input.type).join(', '));

if (typeof sdk.AMMORA_FEE_POLICY_VERSION !== 'string') {
  throw new Error('SDK 0.4.4 is missing AMMORA_FEE_POLICY_VERSION.');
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
console.log('This check validates package identity and exports only; it does not qualify Graduation reserve math.');

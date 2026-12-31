import {
  AMMORA_FEE_POLICY_VERSION, AmmoraV4LaunchCurveClient,
  ammoraLaunchFactoryV4Abi, ammoraLaunchPoolV4Abi,
  giwaSepoliaAutoRoute, giwaSepoliaAutoRouteDeployment,
  resolveAmmoraFinalizedHead, verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import {
  createPublicClient, createWalletClient, custom, defineChain, encodeFunctionData,
  erc20Abi, formatUnits, getAddress, http, isAddress, parseUnits,
} from 'viem';

const CHAIN_ID = 91342, RPC = 'https://sepolia-rpc.giwa.io';
const launch = giwaSepoliaAutoRouteDeployment.contracts.launch;
const chain = defineChain({
  id: CHAIN_ID, name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});
function paced(url, interval = 700) {
  let tail = Promise.resolve(), next = 0;
  return p => {
    const base = http(url, { retryCount: 0 })(p);
    return custom({ request: args => {
      const result = tail.then(async () => {
        await new Promise(r => setTimeout(r, Math.max(0, next - Date.now())));
        try { return await base.request(args); } finally { next = Date.now() + interval; }
      });
      tail = result.catch(() => undefined); return result;
    } }, { retryCount: 0 })(p);
  };
}
const client = createPublicClient({ chain, transport: paced(RPC) });
const $ = id => document.getElementById(id);
const curveInput = $('curveAddress'), loadBtn = $('loadCurveButton'), msg = $('curveMessage');
const details = $('curveDetails'), direction = $('tradeDirection'), amountInput = $('tradeAmount');
const quoteBtn = $('quoteTradeButton'), approveBtn = $('approveTradeButton'), sendBtn = $('confirmTradeButton');
const planView = $('tradePlanView'), refreshBtn = $('refreshGraduationButton');
const graduateBtn = $('graduateButton'), gradView = $('graduationView');
let curve = null, base = null, quote = null, state = null, pending = null;

function say(text, error = false) { msg.textContent = text; msg.dataset.state = error ? 'error' : 'info'; }
function walletProvider() { return window.okxwallet || window.ethereum || null; }
async function getWallet() {
  const p = walletProvider();
  if (!p) throw new Error('Không tìm thấy OKX Wallet / EVM wallet.');
  const accounts = await p.request({ method: 'eth_accounts' });
  if (!accounts?.length) throw new Error('Hãy kết nối ví trước.');
  if (Number.parseInt(await p.request({ method: 'eth_chainId' }), 16) !== CHAIN_ID) throw new Error('Hãy chuyển ví sang GIWA Sepolia.');
  return { p, account: getAddress(accounts[0]) };
}
async function block() { return resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality); }
async function verify(b) {
  await verifyAmmoraV4CoreAtBlock(client, {
    configRegistry: launch.configRegistry, launchFactory: launch.factory,
    graduationAdapter: launch.graduationAdapter, feePolicy: launch.feePolicy,
  }, b);
}
async function info(address, b) {
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20Abi, functionName: 'symbol', blockNumber: b }),
    client.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber: b }),
  ]);
  return { address, symbol, decimals: Number(decimals) };
}
async function loadCurve() {
  loadBtn.disabled = true; quoteBtn.disabled = true; approveBtn.disabled = true; sendBtn.disabled = true; graduateBtn.disabled = true; pending = null;
  try {
    if (!isAddress(curveInput.value.trim())) throw new Error('Nhập địa chỉ token hoặc curve hợp lệ.');
    const input = getAddress(curveInput.value.trim()), b = await block(); await verify(b.number);
    let c = input;
    let token = await client.readContract({ address: launch.factory, abi: ammoraLaunchFactoryV4Abi, functionName: 'tokenForCurve', args: [c], blockNumber: b.number });
    if (!token || /^0x0{40}$/i.test(token)) {
      c = await client.readContract({ address: launch.factory, abi: ammoraLaunchFactoryV4Abi, functionName: 'curveForToken', args: [input], blockNumber: b.number });
      if (!c || /^0x0{40}$/i.test(c)) throw new Error('Địa chỉ không thuộc GIWA V4 LaunchFactory đã ghim.');
      token = await client.readContract({ address: launch.factory, abi: ammoraLaunchFactoryV4Abi, functionName: 'tokenForCurve', args: [c], blockNumber: b.number });
    }
    curve = getAddress(c);
    const sdk = new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
    state = await sdk.getStateAtBlock(b.number);
    if (token.toLowerCase() !== state.baseToken.toLowerCase()
      || state.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()
      || state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) throw new Error('Curve không khớp factory/fee-policy đã xác minh.');
    [base, quote] = await Promise.all([info(state.baseToken, b.number), info(state.quoteToken, b.number)]);
    curveInput.value = curve;
    const progress = await sdk.getMigrationProgressAtBlock(b.number);
    details.textContent = [
      'Token: ' + base.symbol + ' (' + base.address + ')',
      'Curve: ' + curve,
      'Creator: ' + state.creator,
      'Config ID: ' + state.configId,
      'Quote: ' + quote.symbol + ' (' + quote.address + ')',
      'Stage: ' + (state.status === 1 ? 'Active' : state.status === 2 ? 'ReadyToMigrate' : state.status === 3 ? 'Migrated' : state.status),
      'Current fee: ' + ((Number(state.currentFeeBps) + Number(state.currentDynamicFeeBps)) / 100).toFixed(2) + '%',
      'Base reserve: ' + formatUnits(state.baseReserve, base.decimals) + ' ' + base.symbol,
      'Quote reserve: ' + formatUnits(state.quoteReserve, quote.decimals) + ' ' + quote.symbol,
      'Graduation progress: ' + (progress.progressBps / 100).toFixed(2) + '%',
      'Snapshot block: ' + b.number,
    ].join('\n');
    quoteBtn.disabled = state.status !== 1; graduateBtn.disabled = state.status !== 2;
    say('Curve đã xác thực tại block ' + b.number + '.');
    await refreshGraduation();
  } catch (e) { curve = null; state = null; base = null; quote = null; say(e.shortMessage || e.message || 'Không đọc được curve.', true); }
  finally { loadBtn.disabled = false; }
}
async function planTrade(account) {
  if (!curve || !state || !base || !quote) throw new Error('Hãy tải token/curve trước.');
  if (state.status !== 1) throw new Error('Curve không ở trạng thái Active.');
  const sell = direction.value === 'sell', input = sell ? base : quote, output = sell ? quote : base;
  const amount = parseUnits(amountInput.value.trim(), input.decimals);
  if (amount <= 0n) throw new Error('Nhập số lượng lớn hơn 0.');
  const b = await block(); await verify(b.number);
  const sdk = new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
  const current = await sdk.getStateAtBlock(b.number);
  if (current.status !== 1) throw new Error('Curve đã đổi trạng thái. Tải lại.');
  const result = await sdk.inspectExactInputAtBlock(amount, sell, b.number);
  if (result.fill.kind === 'terminal-dust') throw new Error('Terminal dust: output bằng 0. Không approve hoặc gửi.');
  if (result.wouldLeaveTerminalDust) throw new Error('Lệnh mua để lại terminal dust. Chọn số lượng khác.');
  if (result.fill.kind !== 'full' || result.quote.amountLeft !== 0n) throw new Error('Partial/final fill cần luồng Graduation riêng; không gửi lệnh thường.');
  const minOut = result.quote.amountOut * 9900n / 10000n, deadline = b.timestamp + 1200n;
  if (minOut <= 0n) throw new Error('Minimum output bằng 0.');
  const tx = { to: curve, data: encodeFunctionData({
    abi: ammoraLaunchPoolV4Abi, functionName: 'swapExactInput',
    args: [amount, minOut, sell, result.fill.allowPartialFill, account, deadline],
  }) };
  await client.call({ account, ...tx, blockNumber: b.number });
  const [gas, gasPrice, balance, allowance] = await Promise.all([
    client.estimateGas({ account, ...tx }), client.getGasPrice(),
    client.readContract({ address: input.address, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber: b.number }),
    client.readContract({ address: input.address, abi: erc20Abi, functionName: 'allowance', args: [account, curve], blockNumber: b.number }),
  ]);
  if (balance < result.quote.amountIn) throw new Error('Không đủ ' + input.symbol + ' trong ví.');
  return { account, block: b, sell, input, output, quote: result.quote, fee: result.quote.fee, minOut, tx, gas, networkFee: gas * gasPrice, needsApproval: allowance < result.quote.amountIn };
}
async function quoteTrade() {
  quoteBtn.disabled = true; approveBtn.disabled = true; sendBtn.disabled = true; pending = null;
  try {
    const w = await getWallet(); pending = await planTrade(w.account);
    planView.textContent = [
      'Direction: ' + (pending.sell ? 'SELL' : 'BUY'),
      'Input: ' + formatUnits(pending.quote.amountIn, pending.input.decimals) + ' ' + pending.input.symbol,
      'Expected output: ' + formatUnits(pending.quote.amountOut, pending.output.decimals) + ' ' + pending.output.symbol,
      'Minimum output (1% slippage): ' + formatUnits(pending.minOut, pending.output.decimals) + ' ' + pending.output.symbol,
      'Unspent input: ' + formatUnits(pending.quote.amountLeft, pending.input.decimals),
      'Curve fee (raw): ' + pending.fee,
      'Estimated gas: ' + pending.gas,
      'Estimated network fee: ' + formatUnits(pending.networkFee, 18) + ' ETH',
      'Approval: ' + (pending.needsApproval ? 'Approve exact input to ' + curve : 'Allowance sufficient'),
      'Snapshot: block ' + pending.block.number + ' · ' + pending.block.hash,
      'Transaction: swapExactInput → ' + curve,
    ].join('\n');
    approveBtn.disabled = !pending.needsApproval; sendBtn.disabled = pending.needsApproval;
    say(pending.needsApproval ? 'Quote mô phỏng đạt. Cần approve riêng; chưa gửi swap.' : 'Quote mô phỏng đạt. Hãy xác nhận trước khi gửi.');
  } catch (e) { say(e.shortMessage || e.message || 'Quote thất bại.', true); }
  finally { quoteBtn.disabled = false; }
}
async function approveTrade() {
  if (!pending?.needsApproval) return;
  approveBtn.disabled = true;
  try {
    const w = await getWallet();
    if (w.account.toLowerCase() !== pending.account.toLowerCase()) throw new Error('Ví đã đổi. Quote lại.');
    const amount = pending.quote.amountIn;
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [curve, amount] });
    const gas = await client.estimateGas({ account: w.account, to: pending.input.address, data });
    const fee = gas * await client.getGasPrice();
    if (!window.confirm('Approve đúng ' + formatUnits(amount, pending.input.decimals) + ' ' + pending.input.symbol +
      ' cho ' + curve + '? Phí mạng dự kiến: ' + formatUnits(fee, 18) + ' ETH. Swap không tự chạy.')) return;
    const wc = createWalletClient({ account: w.account, chain, transport: custom(w.p) });
    const hash = await wc.writeContract({ account: w.account, address: pending.input.address, abi: erc20Abi, functionName: 'approve', args: [curve, amount] });
    say('Approval submitted: ' + hash + '. Không gửi lại khi chưa rõ trạng thái.');
    const receipt = await client.waitForTransactionReceipt({ hash, retryCount: 0, timeout: 600000 });
    if (receipt.status !== 'success') throw new Error('Approval reverted: ' + hash);
    pending = null; approveBtn.disabled = true; sendBtn.disabled = true;
    say('Approval đã xác nhận. Quote lại để cập nhật giá và mô phỏng; swap chưa được gửi.');
  } catch (e) { say(e.shortMessage || e.message || 'Approval thất bại.', true); }
  finally { approveBtn.disabled = !pending || !pending.needsApproval; }
}
async function confirmTrade() {
  if (!pending || pending.needsApproval) return;
  sendBtn.disabled = true;
  try {
    const w = await getWallet();
    if (w.account.toLowerCase() !== pending.account.toLowerCase()) throw new Error('Ví đã đổi. Quote lại.');
    const p = await planTrade(w.account);
    if (p.needsApproval) throw new Error('Allowance không đủ. Approve rồi quote lại.');
    if (!window.confirm('Xác nhận ' + (p.sell ? 'SELL' : 'BUY') + '?\nInput: ' +
      formatUnits(p.quote.amountIn, p.input.decimals) + ' ' + p.input.symbol +
      '\nExpected: ' + formatUnits(p.quote.amountOut, p.output.decimals) + ' ' + p.output.symbol +
      '\nMinimum: ' + formatUnits(p.minOut, p.output.decimals) + ' ' + p.output.symbol +
      '\nCurve fee raw: ' + p.fee + '\nNetwork fee: ' + formatUnits(p.networkFee, 18) + ' ETH')) return;
    const wc = createWalletClient({ account: w.account, chain, transport: custom(w.p) });
    const hash = await wc.sendTransaction({ account: w.account, chain, ...p.tx });
    say('Swap submitted: ' + hash + '. Không gửi lại khi chưa đối soát.');
    const receipt = await client.waitForTransactionReceipt({ hash, retryCount: 0, timeout: 600000 });
    if (receipt.status !== 'success') throw new Error('Swap reverted: ' + hash);
    pending = null; planView.textContent = '';
    say('Swap đã xác nhận ở block ' + receipt.blockNumber + '. Tải lại curve.');
    await loadCurve();
  } catch (e) { say(e.shortMessage || e.message || 'Swap thất bại.', true); }
  finally { sendBtn.disabled = !pending || pending.needsApproval; }
}
async function refreshGraduation() {
  if (!curve) return;
  refreshBtn.disabled = true; graduateBtn.disabled = true;
  try {
    const b = await block(); await verify(b.number);
    const sdk = new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
    const [s, p] = await Promise.all([sdk.getStateAtBlock(b.number), sdk.getMigrationProgressAtBlock(b.number)]);
    state = s;
    gradView.textContent = [
      'Stage: ' + (s.status === 1 ? 'Active' : s.status === 2 ? 'ReadyToMigrate' : s.status === 3 ? 'Migrated' : s.status),
      'Progress: ' + (p.progressBps / 100).toFixed(2) + '%',
      'Quote reserve: ' + formatUnits(s.quoteReserve, quote.decimals) + ' ' + quote.symbol,
      'Quote target: ' + formatUnits(s.migrationQuoteThreshold, quote.decimals) + ' ' + quote.symbol,
      'Base reserve: ' + formatUnits(s.baseReserve, base.decimals) + ' ' + base.symbol,
      'Base target: ' + formatUnits(s.migrationBaseThreshold, base.decimals) + ' ' + base.symbol + ' (0 = SDK derives)',
      'Canonical pool: ' + s.canonicalPool, 'Snapshot block: ' + b.number,
    ].join('\n');
    graduateBtn.disabled = s.status !== 2;
  } catch (e) { say(e.shortMessage || e.message || 'Không đọc được Graduation state.', true); }
  finally { refreshBtn.disabled = false; }
}
async function graduate() {
  if (!curve) return;
  graduateBtn.disabled = true;
  try {
    const w = await getWallet(), b = await block(); await verify(b.number);
    const sdk = new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
    const s = await sdk.getStateAtBlock(b.number);
    if (s.status !== 2) throw new Error('Migration chỉ chạy khi status = 2; hiện tại là ' + s.status);
    const plan = await sdk.planMigrateAtBlock(b.number);
    await client.call({ account: w.account, ...plan.transaction, blockNumber: b.number });
    const gas = await client.estimateGas({ account: w.account, ...plan.transaction });
    const fee = gas * await client.getGasPrice();
    if (!window.confirm('Xác nhận Graduation riêng?\nCurve: ' + curve + '\nConfig: #' + s.configId +
      '\nEstimated gas: ' + gas + '\nEstimated network fee: ' + formatUnits(fee, 18) + ' ETH')) return;
    const wc = createWalletClient({ account: w.account, chain, transport: custom(w.p) });
    const hash = await wc.sendTransaction({ account: w.account, chain, ...plan.transaction });
    say('Migration submitted: ' + hash + '. Không gửi lại.');
    const receipt = await client.waitForTransactionReceipt({ hash, retryCount: 0, timeout: 600000 });
    if (receipt.status !== 'success') throw new Error('Migration reverted: ' + hash);
    const after = await sdk.getStateAtBlock(receipt.blockNumber);
    if (after.status !== 3 || /^0x0{40}$/i.test(after.canonicalPool)) throw new Error('Receipt thành công nhưng canonical pool chưa đối soát. Giữ hash: ' + hash);
    say('Graduation xác nhận. Canonical pool: ' + after.canonicalPool);
    await loadCurve();
  } catch (e) { say(e.shortMessage || e.message || 'Migration thất bại.', true); }
  finally { graduateBtn.disabled = !state || state.status !== 2; }
}
loadBtn?.addEventListener('click', loadCurve);
quoteBtn?.addEventListener('click', quoteTrade);
approveBtn?.addEventListener('click', approveTrade);
sendBtn?.addEventListener('click', confirmTrade);
refreshBtn?.addEventListener('click', refreshGraduation);
graduateBtn?.addEventListener('click', graduate);
window.addEventListener('giwa-pump-launch-created', event => {
  if (event.detail?.curve) { curveInput.value = event.detail.curve; loadCurve(); }
});

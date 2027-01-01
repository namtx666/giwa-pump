import {
  AMMORA_FEE_POLICY_VERSION, AmmoraV4LaunchCurveClient,
  ammoraLaunchFactoryV4Abi, ammoraLaunchPoolV4Abi,
  giwaSepoliaAutoRoute, giwaSepoliaAutoRouteDeployment,
  resolveAmmoraFinalizedHead, verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import {
  createPublicClient, createWalletClient, custom, decodeEventLog, defineChain, encodeFunctionData,
  erc20Abi, formatUnits, getAddress, http, isAddress, parseUnits, toEventSelector,
} from 'viem';

const CHAIN_ID = 91342, RPC = 'https://sepolia-rpc.giwa.io';
const deployment = giwaSepoliaAutoRouteDeployment;
const launch = deployment.contracts.launch;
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
const wrapAmountInput = $('wrapEthAmount'), wrapBtn = $('wrapEthButton');
const graduateBtn = $('graduateButton'), gradView = $('graduationView');
let curve = null, base = null, quote = null, state = null, pending = null, pendingTxHash = null;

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
async function block() {
  const number = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  const header = await client.getBlock({ blockNumber: number });
  return { number, hash: header.hash, timestamp: header.timestamp };
}
async function verify(b) {
  await verifyAmmoraV4CoreAtBlock(client, {
    configRegistry: launch.configRegistry, launchFactory: launch.factory,
    graduationAdapter: launch.graduationAdapter, feePolicy: launch.feePolicy,
  }, b);
}
async function info(address, b) {
  const [name, symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20Abi, functionName: 'name', blockNumber: b }).catch(() => 'Token'),
    client.readContract({ address, abi: erc20Abi, functionName: 'symbol', blockNumber: b }),
    client.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber: b }),
  ]);
  return { address, name, symbol, decimals: Number(decimals) };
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
    wrapBtn.disabled = quote.address.toLowerCase() !== deployment.contracts.tokens.wrappedNative.toLowerCase();
    say('Curve đã xác thực tại block ' + b.number + '.');
    await refreshGraduation();
  } catch (e) { curve = null; state = null; base = null; quote = null; wrapBtn.disabled = true; say(e.shortMessage || e.message || 'Không đọc được curve.', true); }
  finally { loadBtn.disabled = false; }
}
async function wrapEth() {
  if (pendingTxHash) { say('A previous transaction is unresolved: ' + pendingTxHash, true); return; }
  if (!quote || quote.address.toLowerCase() !== deployment.contracts.tokens.wrappedNative.toLowerCase()) {
    say('This curve does not use the pinned wrapped-native quote asset.', true); return;
  }
  wrapBtn.disabled = true;
  try {
    const w = await getWallet();
    const amount = parseUnits(wrapAmountInput.value.trim(), 18);
    if (amount <= 0n) throw new Error('Nhập lượng ETH muốn wrap lớn hơn 0.');
    const wethAbi = [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }];
    const data = encodeFunctionData({ abi: wethAbi, functionName: 'deposit', args: [] });
    const tx = { to: quote.address, data, value: amount };
    await client.call({ account: w.account, ...tx });
    const [gas, gasPrice, nativeBalance] = await Promise.all([
      client.estimateGas({ account: w.account, ...tx }),
      client.getGasPrice(),
      client.getBalance({ address: w.account }),
    ]);
    const networkFee = gas * gasPrice;
    if (nativeBalance < amount + networkFee) throw new Error('Không đủ ETH cho lượng wrap và phí mạng dự kiến.');
    if (!window.confirm('Wrap ' + formatUnits(amount, 18) + ' ETH thành ' + quote.symbol +
      '?\nEstimated gas: ' + gas + '\nEstimated network fee: ' + formatUnits(networkFee, 18) + ' ETH.')) return;
    const wc = createWalletClient({ account: w.account, chain, transport: custom(w.p) });
    const hash = await wc.sendTransaction({ account: w.account, chain, ...tx });
    pendingTxHash = hash;
    say('Wrap submitted: ' + hash + '. Không gửi lại khi chưa xác nhận.');
    const receipt = await client.waitForTransactionReceipt({ hash, retryCount: 0, timeout: 600000, confirmations: 13 });
    if (receipt.status !== 'success') { pendingTxHash = null; throw new Error('WETH wrap reverted: ' + hash); }
    const wethBalance = await client.readContract({ address: quote.address, abi: erc20Abi, functionName: 'balanceOf', args: [w.account] });
    pendingTxHash = null;
    say('Wrap confirmed. WETH balance: ' + formatUnits(wethBalance, quote.decimals) + ' ' + quote.symbol + '. Quote your buy again.');
  } catch (e) { say(e.shortMessage || e.message || 'Wrap failed.', true); }
  finally { wrapBtn.disabled = pendingTxHash !== null || !quote || quote.address.toLowerCase() !== deployment.contracts.tokens.wrappedNative.toLowerCase(); }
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
  state = current;
  if (current.status !== 1) throw new Error('Curve đã đổi trạng thái. Tải lại.');
  const q = await sdk.quoteExactInputAtBlock(amount, sell, b.number);
  if (q.asOfBlock !== b.number) throw new Error('Quote snapshot differs from the reviewed block.');
  if (q.amountOut <= 0n) throw new Error('Terminal dust: output bằng 0. Không approve hoặc gửi.');
  if (q.amountLeft !== 0n) throw new Error('Partial/final fill cần luồng Graduation riêng; không gửi lệnh thường.');
  const minOut = q.amountOut * 9900n / 10000n, deadline = b.timestamp + 1200n;
  if (minOut <= 0n) throw new Error('Minimum output bằng 0.');
  const tx = { to: curve, data: encodeFunctionData({
    abi: ammoraLaunchPoolV4Abi, functionName: 'swapExactInput',
    args: [amount, minOut, sell, false, account, deadline],
  }) };
  await client.call({ account, ...tx, blockNumber: b.number });
  const [gas, gasPrice, balance, allowance, nativeBalance] = await Promise.all([
    client.estimateGas({ account, ...tx }), client.getGasPrice(),
    client.readContract({ address: input.address, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber: b.number }),
    client.readContract({ address: input.address, abi: erc20Abi, functionName: 'allowance', args: [account, curve], blockNumber: b.number }),
    client.getBalance({ address: account }),
  ]);
  if (balance < q.amountIn) throw new Error('Không đủ ' + input.symbol + ' trong ví.');
  const networkFee = gas * gasPrice;
  if (nativeBalance < networkFee) throw new Error('Không đủ ETH testnet để trả phí mạng dự kiến.');
  const feeRatePercent = (Number(current.currentFeeBps) + Number(current.currentDynamicFeeBps)) / 100;
  return { account, block: b, sell, input, output, quote: q, fee: q.fee, feeRatePercent, minOut, tx, gas, networkFee, needsApproval: allowance < q.amountIn };
}
async function quoteTrade() {
  if (pendingTxHash) { say('A previous transaction is still unresolved: ' + pendingTxHash + '. Check its receipt before continuing.', true); return; }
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
      'Current configured + dynamic fee rate: ' + pending.feeRatePercent.toFixed(2) + '%',
      'Estimated gas: ' + pending.gas,
      'Estimated network fee: ' + formatUnits(pending.networkFee, 18) + ' ETH',
      'Approval: ' + (pending.needsApproval ? 'Approve exact input to ' + curve : 'Allowance sufficient'),
      'Snapshot: block ' + pending.block.number + ' · ' + pending.block.hash,
      'Transaction: swapExactInput → ' + curve,
    ].join('\n');
    approveBtn.disabled = !pending.needsApproval; sendBtn.disabled = pending.needsApproval;
    say(pending.needsApproval ? 'Quote mô phỏng đạt. Cần approve riêng; chưa gửi swap.' : 'Quote mô phỏng đạt. Hãy xác nhận trước khi gửi.');
  } catch (e) {
    const message = e.shortMessage || e.message || 'Quote thất bại.';
    planView.textContent = 'QUOTE THẤT BẠI\\nNguyên nhân: ' + message + '\\nChưa approve và chưa gửi swap.';
    say(message, true);
  }
  finally { quoteBtn.disabled = false; }
}
async function approveTrade() {
  if (pendingTxHash || !pending?.needsApproval) return;
  approveBtn.disabled = true;
  try {
    const w = await getWallet();
    if (w.account.toLowerCase() !== pending.account.toLowerCase()) throw new Error('Ví đã đổi. Quote lại.');
    const amount = pending.quote.amountIn;
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [curve, amount] });
    const [gas, gasPrice, nativeBalance] = await Promise.all([
      client.estimateGas({ account: w.account, to: pending.input.address, data }),
      client.getGasPrice(),
      client.getBalance({ address: w.account }),
    ]);
    const fee = gas * gasPrice;
    if (nativeBalance < fee) throw new Error('Không đủ ETH testnet để trả phí approval dự kiến.');
    if (!window.confirm('Approve đúng ' + formatUnits(amount, pending.input.decimals) + ' ' + pending.input.symbol +
      ' cho ' + curve + '? Phí mạng dự kiến: ' + formatUnits(fee, 18) + ' ETH. Swap không tự chạy.')) return;
    const wc = createWalletClient({ account: w.account, chain, transport: custom(w.p) });
    const hash = await wc.writeContract({ account: w.account, address: pending.input.address, abi: erc20Abi, functionName: 'approve', args: [curve, amount] });
    pendingTxHash = hash;
    say('Approval submitted: ' + hash + '. Không gửi lại khi chưa rõ trạng thái.');
    const receipt = await client.waitForTransactionReceipt({ hash, retryCount: 0, timeout: 600000 });
    if (receipt.status !== 'success') { pendingTxHash = null; throw new Error('Approval reverted: ' + hash); }
    pendingTxHash = null;
    pending = null; approveBtn.disabled = true; sendBtn.disabled = true;
    say('Approval đã xác nhận. Quote lại để cập nhật giá và mô phỏng; swap chưa được gửi.');
  } catch (e) { say(e.shortMessage || e.message || 'Approval thất bại.', true); }
  finally { approveBtn.disabled = Boolean(pendingTxHash) || !pending || !pending.needsApproval; sendBtn.disabled = Boolean(pendingTxHash) || !pending || pending.needsApproval; }
}
async function confirmTrade() {
  if (pendingTxHash || !pending || pending.needsApproval) return;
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
      '\nCurve fee raw: ' + p.fee + '\nCurrent curve fee rate: ' + p.feeRatePercent.toFixed(2) + '%\nNetwork fee: ' + formatUnits(p.networkFee, 18) + ' ETH')) return;
    const wc = createWalletClient({ account: w.account, chain, transport: custom(w.p) });
    const hash = await wc.sendTransaction({ account: w.account, chain, ...p.tx });
    pendingTxHash = hash;
    say('Swap submitted: ' + hash + '. Không gửi lại khi chưa đối soát.');
    const receipt = await client.waitForTransactionReceipt({ hash, retryCount: 0, timeout: 600000 });
    if (receipt.status !== 'success') { pendingTxHash = null; throw new Error('Swap reverted: ' + hash); }
    pendingTxHash = null;
    pending = null; planView.textContent = '';
    say('Swap đã xác nhận ở block ' + receipt.blockNumber + '. Tải lại curve.');
    await loadCurve();
  } catch (e) { say(e.shortMessage || e.message || 'Swap thất bại.', true); }
  finally { sendBtn.disabled = Boolean(pendingTxHash) || !pending || pending.needsApproval; }
}
async function refreshGraduation() {
  if (!curve) return;
  refreshBtn.disabled = true; graduateBtn.disabled = true;
  try {
    const b = await block(); await verify(b.number);
    const sdk = new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
    const [s, p] = await Promise.all([sdk.getStateAtBlock(b.number), sdk.getMigrationProgressAtBlock(b.number)]);
    state = s;
    quoteBtn.disabled = s.status !== 1;
    graduateBtn.disabled = s.status !== 2;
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
  } catch (e) {
    const message = e.shortMessage || e.message || 'Không đọc được Graduation state.';
    gradView.textContent = 'KHÔNG TẢI ĐƯỢC GRADUATION STATUS\\nNguyên nhân: ' + message;
    say(message, true);
  }
  finally { refreshBtn.disabled = false; }
}
async function graduate() {
  if (!curve || pendingTxHash) return;
  graduateBtn.disabled = true;
  try {
    const w = await getWallet(), b = await block(); await verify(b.number);
    const sdk = new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
    const s = await sdk.getStateAtBlock(b.number);
    if (s.status !== 2) throw new Error('Migration chỉ chạy khi status = 2; hiện tại là ' + s.status);
    const plan = await sdk.planMigrateAtBlock(b.number);
    await client.call({ account: w.account, ...plan.transaction, blockNumber: b.number });
    const gas = await client.estimateGas({ account: w.account, ...plan.transaction });
    const gasPrice = await client.getGasPrice();
    const fee = gas * gasPrice;
    const nativeBalance = await client.getBalance({ address: w.account });
    if (nativeBalance < fee) throw new Error('Không đủ ETH testnet để trả phí migration dự kiến.');
    if (!window.confirm('Xác nhận Graduation riêng?\nCurve: ' + curve + '\nConfig: #' + s.configId +
      '\nEstimated gas: ' + gas + '\nEstimated network fee: ' + formatUnits(fee, 18) + ' ETH')) return;
    const wc = createWalletClient({ account: w.account, chain, transport: custom(w.p) });
    const hash = await wc.sendTransaction({ account: w.account, chain, ...plan.transaction });
    pendingTxHash = hash;
    say('Migration submitted: ' + hash + '. Không gửi lại.');
    const receipt = await client.waitForTransactionReceipt({ hash, retryCount: 0, timeout: 600000 });
    if (receipt.status !== 'success') { pendingTxHash = null; throw new Error('Migration reverted: ' + hash); }
    const after = await sdk.getStateAtBlock(receipt.blockNumber);
    if (after.status !== 3 || /^0x0{40}$/i.test(after.canonicalPool)) throw new Error('Receipt thành công nhưng canonical pool chưa đối soát. Giữ hash: ' + hash);
    pendingTxHash = null;
    say('Graduation xác nhận. Canonical pool: ' + after.canonicalPool);
    await loadCurve();
  } catch (e) { say(e.shortMessage || e.message || 'Migration thất bại.', true); }
  finally { graduateBtn.disabled = Boolean(pendingTxHash) || !state || state.status !== 2; }
}
const feedContainer = document.getElementById('launchFeed');
const feedStatus = document.getElementById('launchStatus');
const refreshLaunchesButton = document.getElementById('refreshLaunchesButton');
const launchCreatedAbi = ammoraLaunchFactoryV4Abi.find(item => item.type === 'event' && item.name === 'LaunchCreated');
const LAUNCH_CREATED_TOPIC = toEventSelector(launchCreatedAbi);
const LAUNCH_DEPLOYMENT_BLOCK = 36220000n;
const EXPLORER_API = 'https://sepolia-explorer.giwa.io/api';

function addLaunchCard(item, tokenInfo, quoteInfo, curveState, progressBps) {
  const card = document.createElement('article');
  card.className = 'market-card';
  card.dataset.kind = 'all';
  const top = document.createElement('div'); top.className = 'coin-top';
  const icon = document.createElement('div'); icon.className = 'coin-icon violet'; icon.textContent = 'G';
  const tag = document.createElement('span'); tag.className = 'tag';
  tag.textContent = curveState.status === 1 ? 'ACTIVE CURVE' : curveState.status === 2 ? 'READY TO MIGRATE' : curveState.status === 3 ? 'GRADUATED' : 'UNKNOWN';
  const arrow = document.createElement('a'); arrow.className = 'card-arrow'; arrow.href = 'https://sepolia-explorer.giwa.io/tx/' + item.txHash;
  arrow.target = '_blank'; arrow.rel = 'noopener noreferrer'; arrow.textContent = '↗';
  top.append(icon, tag, arrow);
  const heading = document.createElement('h3'); heading.textContent = tokenInfo.name + ' (' + tokenInfo.symbol + ')';
  const ticker = document.createElement('p'); ticker.className = 'ticker'; ticker.textContent = '$' + tokenInfo.symbol + ' · Config #' + item.configId;
  const details = document.createElement('div'); details.className = 'card-bottom';
  const infoBlock = document.createElement('div');
  const small = document.createElement('small'); small.textContent = 'GRADUATION';
  const strong = document.createElement('b'); strong.textContent = (progressBps / 100).toFixed(2) + '%';
  infoBlock.append(small, strong);
  const reserveBlock = document.createElement('div');
  const reserveSmall = document.createElement('small'); reserveSmall.textContent = 'QUOTE RESERVE';
  const reserveStrong = document.createElement('b'); reserveStrong.textContent = formatUnits(curveState.quoteReserve, quoteInfo.decimals) + ' ' + quoteInfo.symbol;
  reserveBlock.append(reserveSmall, reserveStrong);
  details.append(infoBlock, reserveBlock);
  const addresses = document.createElement('div'); addresses.className = 'launch-addresses';
  const tokenLink = document.createElement('a'); tokenLink.href = 'https://sepolia-explorer.giwa.io/address/' + item.token; tokenLink.target = '_blank'; tokenLink.rel = 'noopener noreferrer'; tokenLink.textContent = 'Token ' + item.token.slice(0,6) + '…' + item.token.slice(-4);
  const curveLink = document.createElement('a'); curveLink.href = 'https://sepolia-explorer.giwa.io/address/' + item.curve; curveLink.target = '_blank'; curveLink.rel = 'noopener noreferrer'; curveLink.textContent = 'Curve ' + item.curve.slice(0,6) + '…' + item.curve.slice(-4);
  addresses.append(tokenLink, curveLink);
  const trade = document.createElement('button'); trade.className = 'outline-btn'; trade.type = 'button'; trade.textContent = 'Load for trading';
  trade.addEventListener('click', () => {
    curveInput.value = item.curve;
    loadCurve();
    document.getElementById('tradeAndGraduation')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  card.append(top, heading, ticker, details, addresses, trade);
  feedContainer.append(card);
}

async function discoverLaunches() {
  if (!feedContainer || !feedStatus || !launchCreatedAbi) return;
  if (refreshLaunchesButton) refreshLaunchesButton.disabled = true;
  feedContainer.replaceChildren();
  feedStatus.textContent = 'Reading LaunchCreated events from GIWA Explorer…';
  try {
    const b = await block();
    await verify(b.number);
    const url = EXPLORER_API + '?module=logs&action=getLogs&address=' + launch.factory
      + '&fromBlock=' + LAUNCH_DEPLOYMENT_BLOCK.toString() + '&toBlock=latest&topic0=' + LAUNCH_CREATED_TOPIC;
    const response = await fetch(url);
    if (!response.ok) throw new Error('GIWA Explorer HTTP ' + response.status);
    const payload = await response.json();
    if (payload.status !== '1' || !Array.isArray(payload.result)) {
      if (payload.status === '0' && String(payload.result).toLowerCase().includes('no records')) {
        feedStatus.textContent = 'No LaunchCreated events were returned by the Explorer.';
        return;
      }
      throw new Error('Explorer logs API did not return a valid LaunchCreated list.');
    }
    const unique = new Map();
    for (const log of payload.result) {
      const decoded = decodeEventLog({ abi: [launchCreatedAbi], data: log.data, topics: log.topics });
      const args = decoded.args;
      const event = {
        token: getAddress(args.token), curve: getAddress(args.curve), creator: getAddress(args.creator),
        configId: args.configId, configHash: args.configHash, metadataURI: args.metadataURI || '',
        blockNumber: BigInt(log.blockNumber), txHash: log.transactionHash,
      };
      if (event.blockNumber <= b.number) unique.set(event.curve.toLowerCase(), event);
    }
    const launches = [...unique.values()].sort((a, z) => a.blockNumber > z.blockNumber ? -1 : 1);
    const recent = launches.slice(0, 8);
    if (!recent.length) {
      feedStatus.textContent = 'No confirmed launches found for this factory at the selected snapshot.';
      return;
    }
    feedStatus.textContent = 'Found ' + launches.length + ' launch event(s). Verifying the latest ' + recent.length + ' at block ' + b.number + '…';
    const [metadata] = await Promise.all([
      Promise.all(recent.map(item => info(item.token, b.number))),
    ]);
    for (let i = 0; i < recent.length; i += 1) {
      const item = recent[i], tokenInfo = metadata[i];
      try {
        const sdk = new AmmoraV4LaunchCurveClient(client, item.curve, {
          launchFactory: launch.factory, feePolicy: launch.feePolicy,
        });
        const curveState = await sdk.getStateAtBlock(b.number);
        const factoryToken = await client.readContract({
          address: launch.factory, abi: ammoraLaunchFactoryV4Abi,
          functionName: 'tokenForCurve', args: [item.curve], blockNumber: b.number,
        });
        if (curveState.asOfBlock !== b.number || factoryToken.toLowerCase() !== item.token.toLowerCase()
          || curveState.baseToken.toLowerCase() !== item.token.toLowerCase()
          || curveState.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()
          || curveState.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) {
          throw new Error('Factory/fee-policy verification mismatch');
        }
        const current = curveState.migrationQuoteThreshold !== 0n ? curveState.quoteReserve : curveState.sqrtPrice;
        const target = curveState.migrationQuoteThreshold !== 0n ? curveState.migrationQuoteThreshold : curveState.migrationSqrtPrice;
        const progress = curveState.status >= 2 || current >= target ? 10000
          : target === 0n ? 0 : Number(current * 10000n / target);
        const quoteInfo = await info(curveState.quoteToken, b.number);
        addLaunchCard(item, tokenInfo, quoteInfo, curveState, progress);
      } catch (error) {
        const card = document.createElement('article'); card.className = 'market-card';
        const heading = document.createElement('h3'); heading.textContent = tokenInfo.name + ' (' + tokenInfo.symbol + ')';
        const note = document.createElement('p'); note.textContent = 'Curve could not be authenticated at this snapshot: ' + (error?.shortMessage || error?.message || 'read failed');
        const link = document.createElement('a'); link.href = 'https://sepolia-explorer.giwa.io/address/' + item.curve;
        link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Inspect curve';
        card.append(heading, note, link); feedContainer.append(card);
      }
    }
    feedStatus.textContent = 'Found ' + launches.length + ' confirmed LaunchCreated events · showing ' + recent.length + ' authenticated recent curves · snapshot block ' + b.number + '.';
  } catch (error) {
    feedStatus.textContent = 'Live launch discovery failed: ' + (error?.shortMessage || error?.message || 'Explorer unavailable') + '. You can still paste a token/curve address below.';
  } finally {
    if (refreshLaunchesButton) refreshLaunchesButton.disabled = false;
  }
}

refreshLaunchesButton?.addEventListener('click', discoverLaunches);
wrapBtn?.addEventListener('click', wrapEth);
loadBtn?.addEventListener('click', loadCurve);
quoteBtn?.addEventListener('click', quoteTrade);
approveBtn?.addEventListener('click', approveTrade);
sendBtn?.addEventListener('click', confirmTrade);
refreshBtn?.addEventListener('click', refreshGraduation);
graduateBtn?.addEventListener('click', graduate);
window.addEventListener('giwa-pump-launch-created', event => {
  if (event.detail?.curve) { curveInput.value = event.detail.curve; loadCurve(); }
});

// Discover recent live launches from the pinned factory; reads only, no wallet signature.
discoverLaunches();

const CHAIN_ID = 91342;
const CHAIN_HEX = "0x" + CHAIN_ID.toString(16);
const RPC_URL = "https://sepolia-rpc.giwa.io";
const walletButton = document.getElementById("walletButton");
const toast = document.getElementById("toast");
let toastTimer;

function notify(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3600);
}
function shortAddress(address) {
  return address ? `${address.slice(0, 6)}…${address.slice(-4)}` : "";
}
async function connectWallet() {
  if (!window.ethereum) {
    notify("No EVM wallet detected. Install MetaMask or another compatible wallet.");
    return;
  }
  try {
    const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    if (!accounts || !accounts.length) throw new Error("No account returned.");
    walletButton.textContent = shortAddress(accounts[0]);
    walletButton.dataset.connected = "true";
    notify("Wallet connected. Check that you are using GIWA Sepolia.");
    await switchToGiwa();
  } catch (error) {
    notify(error?.message || "Wallet connection was cancelled.");
  }
}
async function switchToGiwa() {
  if (!window.ethereum) return;
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: CHAIN_HEX }]
    });
    notify("Wallet is now set to GIWA Sepolia.");
  } catch (error) {
    if (error?.code === 4902) {
      try {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: CHAIN_HEX,
            chainName: "GIWA Sepolia",
            nativeCurrency: { name: "Test Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [RPC_URL]
          }]
        });
        notify("GIWA Sepolia added to your wallet. Review the network details in your wallet.");
      } catch (addError) {
        notify(addError?.message || "Could not add GIWA Sepolia.");
      }
    } else {
      notify(error?.message || "Could not switch network.");
    }
  }
}
walletButton.addEventListener("click", connectWallet);
if (window.ethereum) {
  window.ethereum.on?.("accountsChanged", accounts => {
    walletButton.textContent = accounts?.length ? shortAddress(accounts[0]) : "Connect wallet";
    if (!accounts?.length) delete walletButton.dataset.connected;
  });
  window.ethereum.on?.("chainChanged", () => notify("Wallet network changed. Verify GIWA Sepolia before using testnet features."));
}
document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(item => item.classList.remove("active"));
    tab.classList.add("active");
    const filter = tab.dataset.filter;
    document.querySelectorAll(".market-card").forEach(card => {
      card.classList.toggle("hidden", filter !== "all" && card.dataset.kind !== filter);
    });
  });
});
document.getElementById("launchButton").addEventListener("click", () => {
  notify("Launch flow is a preview only. On-chain token creation is not enabled yet.");
});
document.getElementById("year").textContent = new Date().getFullYear();
document.getElementById("menuButton").addEventListener("click", () => {
  const nav = document.querySelector(".nav");
  const open = nav.style.display === "flex";
  nav.style.display = open ? "" : "flex";
  nav.style.position = open ? "" : "absolute";
  nav.style.top = open ? "" : "70px";
  nav.style.right = open ? "" : "16px";
  nav.style.padding = open ? "" : "18px";
  nav.style.background = open ? "" : "#151a29";
  nav.style.border = open ? "" : "1px solid #30364a";
  nav.style.borderRadius = open ? "" : "10px";
  nav.style.flexDirection = open ? "" : "column";
});

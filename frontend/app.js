// NFT Marketplace demo front-end — ethers v6, MetaMask, testnet only, ETH only.
const NFT_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function ownerOf(uint256) view returns (address)",
  "function tokenURI(uint256) view returns (string)",
  "function totalMinted() view returns (uint256)",
  "function royaltyInfo(uint256,uint256) view returns (address,uint256)",
  "function royaltyReceiver() view returns (address)",
  "function royaltyBps() view returns (uint96)",
  "function getApproved(uint256) view returns (address)",
  "function isApprovedForAll(address,address) view returns (bool)",
  "function approve(address,uint256)"
];
const MARKET_ABI = [
  "function list(address,uint256,uint256) returns (uint256)",
  "function buy(uint256) payable",
  "function cancelListing(uint256)",
  "function createAuction(address,uint256,uint256,uint256) returns (uint256)",
  "function bid(uint256) payable",
  "function settle(uint256)",
  "function cancelAuction(uint256)",
  "function listings(uint256) view returns (address seller, address nft, uint256 tokenId, uint256 price, bool active)",
  "function auctions(uint256) view returns (address seller, address nft, uint256 tokenId, uint256 reservePrice, uint256 endTime, address highestBidder, uint256 highestBid, bool active, bool settled)",
  "function listingOf(address,uint256) view returns (uint256)",
  "function auctionOf(address,uint256) view returns (uint256)",
  "function pendingWithdrawals(address) view returns (uint256)",
  "function withdraw()",
  "function platformFeeBps() view returns (uint256)"
];

let provider, signer, account;
const $ = (id) => document.getElementById(id);
const status = (m) => { $("status").textContent = m; };
const eth = (v) => ethers.formatEther(v) + " ETH";
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);

async function connect() {
  if (!window.ethereum) { status("MetaMask not detected. Install MetaMask to use this demo."); return; }
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  signer = await provider.getSigner();
  account = await signer.getAddress();
  $("account").textContent = "Connected: " + account;
  status("Wallet connected. Paste the contract addresses and load the contract info.");
  refreshContracts();
  refreshPending();
}

function contracts() {
  const nftAddr = $("nftAddr").value.trim();
  const marketAddr = $("marketAddr").value.trim();
  if (!ethers.isAddress(nftAddr) || !ethers.isAddress(marketAddr)) {
    status("Enter valid MarketNFT and Marketplace addresses first.");
    return null;
  }
  return {
    nft: new ethers.Contract(nftAddr, NFT_ABI, signer),
    market: new ethers.Contract(marketAddr, MARKET_ABI, signer),
    nftAddr, marketAddr
  };
}

async function refreshContracts() {
  const c = contracts(); if (!c) return;
  try {
    const name = await c.nft.name().catch(() => "?");
    const symbol = await c.nft.symbol().catch(() => "?");
    const minted = await c.nft.totalMinted().catch(() => null);
    $("collection").textContent = name + " (" + symbol + ")" + (minted !== null ? " — " + minted.toString() + " minted" : "");
    const receiver = await c.nft.royaltyReceiver();
    const bps = await c.nft.royaltyBps();
    $("collectionRoyalty").textContent = (Number(bps) / 100) + "% to " + short(receiver);
    const feeBps = await c.market.platformFeeBps();
    $("platformFee").textContent = (Number(feeBps) / 100) + "%";
    status("Contract info loaded.");
  } catch (e) { status("Load failed: " + (e.shortMessage || e.message)); }
}

// --- Gallery ---------------------------------------------------------------

async function loadToken() {
  const c = contracts(); if (!c || !signer) return;
  const tokenId = $("galleryTokenId").value;
  if (tokenId === "") { status("Enter a token ID."); return; }
  try {
    const owner = await c.nft.ownerOf(tokenId);
    $("tokenOwner").textContent = owner;
    $("tokenUri").textContent = await c.nft.tokenURI(tokenId).catch(() => "—");
    const [receiver, amount] = await c.nft.royaltyInfo(tokenId, ethers.parseEther("1"));
    $("tokenRoyalty").textContent = eth(amount) + " to " + short(receiver);
    const listingId = await c.market.listingOf(c.nftAddr, tokenId);
    const auctionId = await c.market.auctionOf(c.nftAddr, tokenId);
    if (listingId > 0n) {
      const l = await c.market.listings(listingId);
      $("tokenMarket").textContent = l.active ? "Listed as #" + listingId.toString() + " at " + eth(l.price) : "Not on the market";
      $("buyListingId").value = listingId.toString();
    } else if (auctionId > 0n) {
      const a = await c.market.auctions(auctionId);
      $("tokenMarket").textContent = a.active && !a.settled ? "In auction #" + auctionId.toString() : "Not on the market";
      $("aucId").value = auctionId.toString();
    } else {
      $("tokenMarket").textContent = "Not on the market";
    }
    status("Token #" + tokenId + " loaded.");
  } catch (e) { status("Load token failed (does it exist?): " + (e.shortMessage || e.message)); }
}

// --- Listings ----------------------------------------------------------------

async function ensureApproval(c, tokenId) {
  const approved = await c.nft.getApproved(tokenId).catch(() => ethers.ZeroAddress);
  const operator = await c.nft.isApprovedForAll(account, c.marketAddr).catch(() => false);
  if (approved !== c.marketAddr && !operator) {
    status("Approving the marketplace for token #" + tokenId + "… confirm in MetaMask.");
    await (await c.nft.approve(c.marketAddr, tokenId)).wait();
  }
}

async function listToken() {
  const c = contracts(); if (!c) return;
  const tokenId = $("listTokenId").value;
  const priceStr = $("listPrice").value;
  if (tokenId === "" || !priceStr) { status("Enter a token ID and a price."); return; }
  const price = ethers.parseEther(priceStr);
  if (price <= 0n) { status("Price must be above zero."); return; }
  try {
    await ensureApproval(c, tokenId);
    const listingId = await c.market.list.staticCall(c.nftAddr, tokenId, price);
    status("Listing token… confirm in MetaMask.");
    await (await c.market.list(c.nftAddr, tokenId, price)).wait();
    $("lastListing").textContent = "Listing #" + listingId.toString() + " at " + eth(price);
    $("buyListingId").value = listingId.toString();
    status("Listed. The NFT is now escrowed in the marketplace as listing #" + listingId.toString() + ".");
    refreshPending();
  } catch (e) { status("List failed: " + (e.shortMessage || e.message)); }
}

async function readListing(c) {
  const id = $("buyListingId").value;
  if (id === "") { status("Enter a listing ID."); return null; }
  const l = await c.market.listings(id);
  if (l.seller === ethers.ZeroAddress) { status("Listing #" + id + " does not exist."); return null; }
  return { id, l };
}

async function loadListing() {
  const c = contracts(); if (!c || !signer) return;
  try {
    const r = await readListing(c); if (!r) return;
    $("listingSeller").textContent = r.l.seller;
    $("listingToken").textContent = "#" + r.l.tokenId.toString() + " (" + short(r.l.nft) + ")";
    $("listingPrice").textContent = eth(r.l.price);
    $("listingActive").textContent = r.l.active ? "Yes" : "No";
    status("Listing #" + r.id + " loaded.");
  } catch (e) { status("Load listing failed: " + (e.shortMessage || e.message)); }
}

async function buy() {
  const c = contracts(); if (!c) return;
  try {
    const r = await readListing(c); if (!r) return;
    if (!r.l.active) { status("Listing is not active."); return; }
    status("Buying at exactly " + eth(r.l.price) + "… confirm in MetaMask.");
    await (await c.market.buy(r.id, { value: r.l.price })).wait();
    status("Bought. The NFT is yours; seller / royalty / fee were credited as pull payments.");
    loadListing(); refreshPending();
  } catch (e) { status("Buy failed: " + (e.shortMessage || e.message)); }
}

async function cancelListing() {
  const c = contracts(); if (!c) return;
  const id = $("buyListingId").value;
  if (id === "") { status("Enter a listing ID."); return; }
  try {
    status("Cancelling listing… confirm in MetaMask.");
    await (await c.market.cancelListing(id)).wait();
    status("Listing cancelled. The escrowed NFT returned to the seller.");
    loadListing();
  } catch (e) { status("Cancel failed: " + (e.shortMessage || e.message)); }
}

// --- Auctions ------------------------------------------------------------------

async function createAuction() {
  const c = contracts(); if (!c) return;
  const tokenId = $("aucTokenId").value;
  const reserveStr = $("aucReserve").value;
  const duration = $("aucDuration").value;
  if (tokenId === "" || !reserveStr || duration === "") { status("Enter token ID, reserve, and duration."); return; }
  const reserve = ethers.parseEther(reserveStr);
  if (reserve <= 0n) { status("Reserve must be above zero."); return; }
  try {
    await ensureApproval(c, tokenId);
    const auctionId = await c.market.createAuction.staticCall(c.nftAddr, tokenId, reserve, duration);
    status("Creating auction… confirm in MetaMask.");
    await (await c.market.createAuction(c.nftAddr, tokenId, reserve, duration)).wait();
    $("lastAuction").textContent = "Auction #" + auctionId.toString();
    $("aucId").value = auctionId.toString();
    status("Auction #" + auctionId.toString() + " created. The NFT is escrowed until settlement.");
  } catch (e) { status("Create auction failed: " + (e.shortMessage || e.message)); }
}

async function readAuction(c) {
  const id = $("aucId").value;
  if (id === "") { status("Enter an auction ID."); return null; }
  const a = await c.market.auctions(id);
  if (a.seller === ethers.ZeroAddress) { status("Auction #" + id + " does not exist."); return null; }
  return { id, a };
}

function minNextBid(a) {
  if (a.highestBidder === ethers.ZeroAddress) return a.reservePrice;
  return a.highestBid + (a.highestBid * 500n) / 10000n; // MIN_INCREMENT_BPS = 5%
}

async function loadAuction() {
  const c = contracts(); if (!c || !signer) return;
  try {
    const r = await readAuction(c); if (!r) return;
    const a = r.a;
    $("aucSeller").textContent = a.seller;
    $("aucToken").textContent = "#" + a.tokenId.toString() + " (" + short(a.nft) + ")";
    $("aucReserveOut").textContent = eth(a.reservePrice);
    $("aucHighest").textContent = a.highestBidder === ethers.ZeroAddress
      ? "No bids yet"
      : eth(a.highestBid) + " by " + short(a.highestBidder);
    const end = new Date(Number(a.endTime) * 1000);
    const secsLeft = Number(a.endTime) - Math.floor(Date.now() / 1000);
    $("aucEnd").textContent = a.settled ? "Settled" : !a.active ? "Cancelled"
      : end.toLocaleString() + (secsLeft > 0 ? " (" + secsLeft + "s left)" : " (ended — settle now)");
    $("aucMinBid").textContent = a.active && !a.settled ? eth(minNextBid(a)) : "—";
    status("Auction #" + r.id + " loaded.");
  } catch (e) { status("Load auction failed: " + (e.shortMessage || e.message)); }
}

async function bid() {
  const c = contracts(); if (!c) return;
  const amountStr = $("bidAmount").value;
  if (!amountStr) { status("Enter a bid amount."); return; }
  try {
    const r = await readAuction(c); if (!r) return;
    const amount = ethers.parseEther(amountStr);
    const min = minNextBid(r.a);
    if (amount < min) { status("Bid is below the minimum: " + eth(min) + "."); return; }
    status("Placing bid of " + eth(amount) + "… confirm in MetaMask.");
    await (await c.market.bid(r.id, { value: amount })).wait();
    status("Bid placed. Any outbid bidder was refunded as a pull payment.");
    loadAuction(); refreshPending();
  } catch (e) { status("Bid failed: " + (e.shortMessage || e.message)); }
}

async function settle() {
  const c = contracts(); if (!c) return;
  const id = $("aucId").value;
  if (id === "") { status("Enter an auction ID."); return; }
  try {
    status("Settling auction… confirm in MetaMask.");
    await (await c.market.settle(id)).wait();
    status("Settled. Winner received the NFT (or it returned to the seller if there were no bids); proceeds credited as pull payments.");
    loadAuction(); refreshPending();
  } catch (e) { status("Settle failed (auction may not have ended yet): " + (e.shortMessage || e.message)); }
}

async function cancelAuction() {
  const c = contracts(); if (!c) return;
  const id = $("aucId").value;
  if (id === "") { status("Enter an auction ID."); return; }
  try {
    status("Cancelling auction… confirm in MetaMask.");
    await (await c.market.cancelAuction(id)).wait();
    status("Auction cancelled. The escrowed NFT returned to the seller.");
    loadAuction();
  } catch (e) { status("Cancel failed: " + (e.shortMessage || e.message)); }
}

// --- Pull payments ---------------------------------------------------------------

async function refreshPending() {
  const c = contracts(); if (!c || !signer) return;
  try {
    $("pending").textContent = eth(await c.market.pendingWithdrawals(account));
  } catch (e) { status("Refresh failed: " + (e.shortMessage || e.message)); }
}

async function withdraw() {
  const c = contracts(); if (!c) return;
  try {
    const amount = await c.market.pendingWithdrawals(account);
    if (amount <= 0n) { status("Nothing pending to withdraw."); return; }
    status("Withdrawing " + eth(amount) + "… confirm in MetaMask.");
    await (await c.market.withdraw()).wait();
    status("Withdrawn to your wallet.");
    refreshPending();
  } catch (e) { status("Withdraw failed: " + (e.shortMessage || e.message)); }
}

$("connect").onclick = connect;
$("refreshContracts").onclick = refreshContracts;
$("loadToken").onclick = loadToken;
$("listBtn").onclick = listToken;
$("loadListing").onclick = loadListing;
$("buyBtn").onclick = buy;
$("cancelListingBtn").onclick = cancelListing;
$("createAuctionBtn").onclick = createAuction;
$("loadAuction").onclick = loadAuction;
$("bidBtn").onclick = bid;
$("settleBtn").onclick = settle;
$("cancelAuctionBtn").onclick = cancelAuction;
$("refreshPending").onclick = refreshPending;
$("withdrawBtn").onclick = withdraw;

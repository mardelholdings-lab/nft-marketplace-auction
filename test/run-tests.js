// NFT Marketplace + Auction — executable test suite
// Compiles MarketNFT + Marketplace with solc 0.8.20, deploys them to a local
// Ganache chain, and exercises listings, offers, auctions, royalties and fees.
// Money math: royalty 5% (creator), platform fee 2.5% — all asserted exactly.
// Run: npm install && npm test
const fs = require("fs");
const path = require("path");
const solc = require("solc");
const ganache = require("ganache");
const { ethers } = require("ethers");

const ROOT = path.join(__dirname, "..");
let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("  PASS", name); }
  else { failed++; console.log("  FAIL", name); }
}
async function expectRevert(name, promise) {
  try { await promise; check(name + " (reverts)", false); }
  catch { check(name + " (reverts)", true); }
}

function compile() {
  const files = ["MarketNFT.sol", "Marketplace.sol"];
  const sources = {};
  for (const f of files) sources[f] = { content: fs.readFileSync(path.join(ROOT, "contracts", f), "utf8") };
  const input = { language: "Solidity", sources,
    settings: { outputSelection: { "*": { "*": ["abi", "evm.bytecode"] } } } };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter(e => e.severity === "error");
  if (errors.length) throw new Error(errors.map(e => e.formattedMessage).join("\n"));
  const artifacts = {};
  for (const f in out.contracts) for (const c in out.contracts[f])
    if (out.contracts[f][c].evm.bytecode.object) artifacts[c] = out.contracts[f][c];
  return artifacts;
}

async function main() {
  const art = compile();
  console.log("Compiled:", Object.keys(art).join(", "));
  const server = ganache.server({ logging: { quiet: true } });
  await server.listen(0);
  const port = server.address().port;
  // cacheTimeout -1: ethers otherwise serves stale results against an
  // instant-mining local chain, which breaks balance assertions.
  const provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${port}`, undefined, { cacheTimeout: -1 });
  const [creator, seller, buyer, offeror, bidderA, bidderB, platform] = await Promise.all(
    [0, 1, 2, 3, 4, 5, 6].map(i => provider.getSigner(i)));
  const ETH = n => ethers.parseEther(String(n));
  const bal = async a => BigInt(await provider.send("eth_getBalance", [await a.getAddress(), "latest"]));
  const addr = async a => a.getAddress();
  async function increaseTime(seconds) {
    await provider.send("evm_increaseTime", [seconds]);
    await provider.send("evm_mine", []);
  }

  async function deploy(name, signer, args = []) {
    const f = new ethers.ContractFactory(art[name].abi, art[name].evm.bytecode.object, signer);
    const c = await f.deploy(...args); await c.waitForDeployment(); return c;
  }

  // Collection: 5% royalty to the creator. Marketplace: 2.5% fee to platform.
  const nft = await deploy("MarketNFT", creator,
    ["Mardel Art", "MRDL", "ipfs://mardel/", await addr(creator), 500]);
  const market = await deploy("Marketplace", platform, [await addr(platform), 250]);
  const mkt = await market.getAddress();
  const pending = async a => market.pendingWithdrawals(await addr(a));

  console.log("\nMarketNFT basics + EIP-2981");
  {
    await (await nft.connect(creator).mint(await addr(seller))).wait(); // token 1
    check("ownerOf(1) is seller", (await nft.ownerOf(1)) === await addr(seller));
    check("balanceOf(seller) is 1", (await nft.balanceOf(await addr(seller))) === 1n);
    const [recv, amt] = await nft.royaltyInfo(1, ETH(10));
    check("royaltyInfo receiver is creator", recv === await addr(creator));
    check("royaltyInfo 5% of 10 ETH = 0.5 ETH", amt === ETH(0.5));
    await expectRevert("non-creator mint", nft.connect(seller).mint(await addr(seller)));
    await expectRevert("unauthorized transferFrom",
      nft.connect(buyer).transferFrom(await addr(seller), await addr(buyer), 1));
  }

  console.log("\nFixed-price listing: buy");
  {
    await (await nft.connect(seller).approve(mkt, 1)).wait();
    await (await market.connect(seller).list(await nft.getAddress(), 1, ETH(10))).wait(); // listing 1
    check("NFT escrowed in marketplace", (await nft.ownerOf(1)) === mkt);
    await expectRevert("buy with too little (9 ETH)", market.connect(buyer).buy(1, { value: ETH(9) }));
    await expectRevert("buy with too much (11 ETH)", market.connect(buyer).buy(1, { value: ETH(11) }));
    await (await market.connect(buyer).buy(1, { value: ETH(10) })).wait();
    check("buyer owns the NFT", (await nft.ownerOf(1)) === await addr(buyer));
    check("seller credited 9.25 ETH (10 - 0.5 royalty - 0.25 fee)", (await pending(seller)) === ETH(9.25));
    check("creator credited 0.5 ETH royalty", (await pending(creator)) === ETH(0.5));
    check("platform credited 0.25 ETH fee", (await pending(platform)) === ETH(0.25));
    const before = await bal(seller);
    await (await market.connect(seller).withdraw()).wait();
    const gained = (await bal(seller)) - before;
    check("seller withdraw pays ~9.25 ETH (minus gas)", gained < ETH(9.25) && gained > ETH(9.24));
    check("seller pending is 0 after withdraw", (await pending(seller)) === 0n);
    await expectRevert("buy an inactive listing", market.connect(buyer).buy(1, { value: ETH(10) }));
  }

  console.log("\nFixed-price listing: cancel");
  {
    await (await nft.connect(creator).mint(await addr(seller))).wait(); // token 2
    await (await nft.connect(seller).approve(mkt, 2)).wait();
    await (await market.connect(seller).list(await nft.getAddress(), 2, ETH(3))).wait(); // listing 2
    await expectRevert("non-seller cancel", market.connect(buyer).cancelListing(2));
    await (await market.connect(seller).cancelListing(2)).wait();
    check("NFT returned to seller", (await nft.ownerOf(2)) === await addr(seller));
    await expectRevert("buy a cancelled listing", market.connect(buyer).buy(2, { value: ETH(3) }));
  }

  console.log("\nOffers: accept + cancel + expiry");
  {
    await (await nft.connect(creator).mint(await addr(seller))).wait(); // token 3
    await (await market.connect(offeror).makeOffer(await nft.getAddress(), 3, 3600, { value: ETH(4) })).wait(); // offer 1
    await expectRevert("non-owner accept", market.connect(buyer).acceptOffer(1));
    await (await nft.connect(seller).approve(mkt, 3)).wait();
    // note: accept uses transferFrom, so the seller approves the marketplace
    await (await market.connect(seller).acceptOffer(1)).wait();
    check("offeror owns the NFT", (await nft.ownerOf(3)) === await addr(offeror));
    check("seller credited 3.7 ETH (4 - 0.2 royalty - 0.1 fee)", (await pending(seller)) === ETH(3.7));
    check("creator royalty now 0.7 ETH total", (await pending(creator)) === ETH(0.7));
    check("platform fee now 0.35 ETH total", (await pending(platform)) === ETH(0.35));

    await (await nft.connect(creator).mint(await addr(seller))).wait(); // token 4
    await (await market.connect(offeror).makeOffer(await nft.getAddress(), 4, 3600, { value: ETH(2) })).wait(); // offer 2
    await (await market.connect(offeror).cancelOffer(2)).wait();
    check("cancelled offer refunds offeror as pull payment", (await pending(offeror)) === ETH(2));
    await expectRevert("accept a cancelled offer", market.connect(seller).acceptOffer(2));

    await (await market.connect(offeror).makeOffer(await nft.getAddress(), 4, 60, { value: ETH(1) })).wait(); // offer 3
    await increaseTime(120);
    await expectRevert("accept an expired offer", market.connect(seller).acceptOffer(3));
    await (await market.connect(offeror).cancelOffer(3)).wait();
    check("expired offer still refundable to offeror", (await pending(offeror)) === ETH(3));
  }

  console.log("\nEnglish auction");
  {
    await (await nft.connect(creator).mint(await addr(seller))).wait(); // token 5
    await (await nft.connect(seller).approve(mkt, 5)).wait();
    await (await market.connect(seller).createAuction(await nft.getAddress(), 5, ETH(1), 3600)).wait(); // auction 1
    check("auction NFT escrowed", (await nft.ownerOf(5)) === mkt);
    const a0 = await market.auctions(1);
    await expectRevert("bid below reserve", market.connect(bidderA).bid(1, { value: ETH(0.5) }));
    await (await market.connect(bidderA).bid(1, { value: ETH(1) })).wait();
    await expectRevert("bid below 5% minimum increment (1.04)", market.connect(bidderB).bid(1, { value: ETH(1.04) }));
    await (await market.connect(bidderB).bid(1, { value: ETH(1.05) })).wait();
    check("outbid bidderA refunded 1 ETH as pull payment", (await pending(bidderA)) === ETH(1));
    await expectRevert("settle before end", market.connect(seller).settle(1));

    // Move to 300s before the end, then bid: anti-snipe extends the end.
    await increaseTime(3300);
    await (await market.connect(bidderA).bid(1, { value: ETH(1.11) })).wait();
    check("outbid bidderB refunded 1.05 ETH as pull payment", (await pending(bidderB)) === ETH(1.05));
    const lastBlock = await provider.getBlock("latest");
    const a1 = await market.auctions(1);
    check("anti-snipe extended endTime to bid block + 600s",
      a1.endTime === BigInt(lastBlock.timestamp) + 600n && a1.endTime > a0.endTime);
    await expectRevert("settle before extended end", market.connect(seller).settle(1));

    await increaseTime(601);
    await (await market.connect(seller).settle(1)).wait();
    check("winner bidderA owns the NFT", (await nft.ownerOf(5)) === await addr(bidderA));
    check("seller credited +1.02675 ETH (1.11 - 0.0555 royalty - 0.02775 fee)",
      (await pending(seller)) === ETH(3.7) + ETH(1.02675));
    check("creator royalty now 0.7555 ETH total", (await pending(creator)) === ETH(0.7555));
    check("platform fee now 0.37775 ETH total", (await pending(platform)) === ETH(0.37775));
    const before = await bal(bidderB);
    await (await market.connect(bidderB).withdraw()).wait();
    const gained = (await bal(bidderB)) - before;
    check("bidderB withdraw pays ~1.05 ETH refund (minus gas)", gained < ETH(1.05) && gained > ETH(1.04));
  }

  console.log("\nAuction with no bids returns the NFT");
  {
    await (await nft.connect(creator).mint(await addr(seller))).wait(); // token 6
    await (await nft.connect(seller).approve(mkt, 6)).wait();
    await (await market.connect(seller).createAuction(await nft.getAddress(), 6, ETH(1), 600)).wait(); // auction 2
    await increaseTime(601);
    await (await market.connect(seller).settle(2)).wait();
    check("unsold NFT returned to seller", (await nft.ownerOf(6)) === await addr(seller));
    await expectRevert("double settle", market.connect(seller).settle(2));
  }

  await server.close();
  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });

# NFT Marketplace + Auction

A self-contained ERC-721 token and a full-featured marketplace — fixed-price
listings, escrowed offers, and English auctions — with a platform fee and
EIP-2981 creator royalties split on **every** sale. No external imports;
everything compiles from the two files in `contracts/`.

Built as portfolio / educational code for the Mardel Holdings Solidity slate
(Build #8 of the Top-10). **Not audited. Do not use with real funds.**

## Contracts

### MarketNFT.sol — the token
A from-scratch ERC-721 collection:
- Core surface: `balanceOf`, `ownerOf`, `approve`, `getApproved`,
  `setApprovalForAll`, `isApprovedForAll`, `transferFrom`, `safeTransferFrom`
  (with the ERC-721 receiver check), `supportsInterface`.
- The deployer is the collection **creator** and the only minter.
- **EIP-2981 royalties:** royalty receiver + bps are set at collection level
  in the constructor (`royaltyInfo(tokenId, salePrice)`), and the creator can
  retune them with `setRoyalty`.
- `tokenURI` is a plain `baseURI + tokenId` concatenation.

**Deliberately not implemented** (this is a teaching implementation, not the
full spec surface): ERC-721 Enumerable, per-token royalty overrides, token
burning, and metadata JSON handling.

### Marketplace.sol — the market
- **Fixed-price listings** — the NFT is escrowed in the contract on `list`;
  `buy` requires the exact price; `cancelListing` returns the NFT.
- **Offers** — anyone can escrow ETH against any (non-escrowed) token with an
  expiry; the token owner accepts, or the offeror cancels for a refund.
  Accepting an offer requires the owner to have approved the marketplace to
  move the token (the standard approval flow).
- **English auctions** — NFT escrowed; first bid must meet the reserve, later
  bids must beat the highest bid by ≥ 5%; **anti-snipe**: a bid in the final
  10 minutes extends the end by 10 minutes; `settle` after the end pays out,
  or returns the NFT if there were no bids. Sellers can cancel a bid-less
  auction.
- **Money split on every sale** (listing, offer, or auction):
  creator royalty (via the token's EIP-2981 `royaltyInfo`) + platform fee
  (2.5% by default) + the rest to the seller.
- **Pull payments everywhere:** no ETH is ever pushed. Sale proceeds,
  royalties, fees, offer refunds and outbid refunds are credited to
  `pendingWithdrawals` and claimed with `withdraw()` — a reverting receiver
  can never block a sale, a bid, or someone else's refund.
- Checks-effects-interactions plus a reentrancy lock on every value-moving
  function.

## Demo front-end (`frontend/`)

A working marketplace UI for MarketNFT + Marketplace: MetaMask connect, a
gallery panel (look up any token ID for its owner, token URI, EIP-2981
royalty on a reference sale, and live market status), list-for-sale with
automatic approval, buy at the exact listing price, and a full auction panel
(create with reserve + duration, load state with minimum-next-bid, bid, and
settle after the end). Sale proceeds, royalties, and refunds land in the
pull-payment panel — check `pendingWithdrawals` and claim with `withdraw()`.
Static HTML + ethers v6 — open `frontend/index.html`, deploy the contracts on
a testnet (Sepolia / BNB Testnet / Base Sepolia), paste the addresses,
connect, and trade. **Testnet demo only, ETH only — no real funds.**

## Tests

`npm install && npm test` — compiles with solc 0.8.20 and runs the suite
against a local Ganache chain (ethers v6). See `TEST-REPORT.md` for the
latest run. Coverage includes exact-to-the-wei split math on all three sale
types, wrong-price reverts, cancel flows, offer expiry, the 5% minimum
increment, pull-refunds for outbid bidders, anti-snipe extension timing,
settle-before-end reverts, and the no-bid auction return path.

## Limitations

- Educational templates, **not audited**; no fuzzing or formal verification.
- One NFT contract interface is assumed (ERC-721 + optional EIP-2981);
  non-2981 tokens simply pay no royalty (handled via try/catch).
- No ERC-20 payment support — all sales are in ETH.
- The demo front-end (above) is a testnet showcase, not a production UI —
  no offer panel yet; offers are contract calls (Remix or scripts).
- Before any real deployment: independent audit, multisig ownership,
  and a testnet shakedown.

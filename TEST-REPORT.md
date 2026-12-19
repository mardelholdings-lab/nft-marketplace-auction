# NFT Marketplace + Auction — Test Report

**Run:** Dec 19, 2026 · solc 0.8.20 · local Ganache chain · ethers v6
**Result: 43 passed, 0 failed** (`npm install && npm test`, first full run green)

Test configuration: MarketNFT royalty **5%** to the creator, Marketplace
platform fee **2.5%**. All money splits asserted exactly (to the wei) against
`pendingWithdrawals`; actual ETH movement verified on representative
withdrawals (balance gain = credit minus gas).

## What was exercised
- **MarketNFT (6 checks):** mint + `ownerOf`/`balanceOf`; `royaltyInfo(1, 10 ETH)`
  returns the creator and exactly 0.5 ETH; non-creator mint reverts;
  unauthorized `transferFrom` reverts.
- **Fixed-price buy (10 checks):** NFT escrowed on list; buy at 9 ETH and at
  11 ETH both revert (exact price required); buy at 10 ETH moves the NFT to
  the buyer and credits seller 9.25 / creator 0.5 / platform 0.25 ETH;
  seller `withdraw()` pays out and zeroes the credit; buying an inactive
  listing reverts.
- **Listing cancel (3 checks):** non-seller cancel reverts; seller cancel
  returns the NFT; buying a cancelled listing reverts.
- **Offers (9 checks):** non-owner accept reverts; accept moves the NFT to the
  offeror and credits seller 3.7 / creator +0.2 / platform +0.1 ETH on a 4 ETH
  offer; cancel refunds the offeror as a pull payment; accepting a cancelled
  offer reverts; accepting after expiry (time-travel +120s on a 60s offer)
  reverts, and the expired offer remains refundable to the offeror.
- **English auction (13 checks):** NFT escrowed; bid below the 1 ETH reserve
  reverts; a 1.04 ETH raise reverts (5% minimum increment over 1 ETH = 1.05);
  outbid bidders are credited pull refunds (1 ETH, then 1.05 ETH); settle
  before the end reverts; a bid placed 300s before the end triggers the
  anti-snipe extension (endTime becomes bid-block time + 600s exactly) and
  settle before the extended end reverts; after time-travel past the end,
  settle gives the NFT to the winner (1.11 ETH) and credits seller +1.02675 /
  creator +0.0555 / platform +0.02775 ETH; the losing bidder withdraws the
  1.05 ETH refund.
- **No-bid auction (2 checks):** settle after the end returns the NFT to the
  seller; a second settle reverts.

## Honest scope
Functional + access-control tests on a local chain with exact money math.
Not an independent audit; no fuzzing, invariant testing, or mainnet
conditions. The contracts are educational templates — not audited, and not
for real funds at scale until audit + multisig per the README.

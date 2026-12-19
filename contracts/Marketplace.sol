// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Marketplace
/// @notice Fixed-price listings, escrowed offers, and English auctions for
///         ERC-721 tokens, with a platform fee and EIP-2981 creator royalties
///         taken on every sale.
/// @dev Design choices:
///      - Listings and auctions ESCROW the NFT inside this contract.
///      - Offers escrow the bidder's ETH inside this contract.
///      - ALL ETH payouts are pull-pattern: sale proceeds, royalties, fees,
///        offer refunds and auction outbid refunds are credited to
///        `pendingWithdrawals` and claimed via `withdraw()`. Nothing is
///        pushed, so a reverting receiver can never block a sale or a bid.
///      - Checks-effects-interactions + a reentrancy lock on every function
///        that moves value.
///      Educational code — not audited.
contract Marketplace {
    uint256 public constant MAX_BPS = 10000;
    /// @notice If a bid lands within this many seconds of the end, the
    ///         auction extends by this many seconds (anti-snipe).
    uint256 public constant ANTI_SNIPE_WINDOW = 600;
    /// @notice Minimum raise over the current highest bid, in bps (5%).
    uint256 public constant MIN_INCREMENT_BPS = 500;

    address public immutable owner;
    address public immutable feeRecipient;
    uint256 public platformFeeBps; // default 250 = 2.5%

    // --- Listings ----------------------------------------------------------
    struct Listing {
        address seller;
        address nft;
        uint256 tokenId;
        uint256 price;
        bool active;
    }

    // --- Offers --------------------------------------------------------------
    struct Offer {
        address offeror;
        address nft;
        uint256 tokenId;
        uint256 amount;
        uint256 expiry; // unix timestamp; acceptable while block.timestamp <= expiry
        bool active;
    }

    // --- Auctions --------------------------------------------------------------
    struct Auction {
        address seller;
        address nft;
        uint256 tokenId;
        uint256 reservePrice;
        uint256 endTime;
        address highestBidder;
        uint256 highestBid;
        bool active;
        bool settled;
    }

    uint256 private _nextListingId = 1;
    uint256 private _nextOfferId = 1;
    uint256 private _nextAuctionId = 1;

    mapping(uint256 => Listing) public listings;
    mapping(uint256 => Offer) public offers;
    mapping(uint256 => Auction) public auctions;
    /// @notice (nft, tokenId) -> listingId / auctionId while escrowed here, else 0.
    mapping(address => mapping(uint256 => uint256)) public listingOf;
    mapping(address => mapping(uint256 => uint256)) public auctionOf;
    /// @notice Pull-payment balances.
    mapping(address => uint256) public pendingWithdrawals;

    bool private _locked;
    modifier nonReentrant() {
        require(!_locked, "Reentrant call");
        _locked = true;
        _;
        _locked = false;
    }

    event Listed(uint256 indexed listingId, address indexed seller, address indexed nft, uint256 tokenId, uint256 price);
    event ListingCancelled(uint256 indexed listingId);
    event Sold(uint256 indexed listingId, address indexed buyer, uint256 price);
    event OfferMade(uint256 indexed offerId, address indexed offeror, address indexed nft, uint256 tokenId, uint256 amount, uint256 expiry);
    event OfferCancelled(uint256 indexed offerId);
    event OfferAccepted(uint256 indexed offerId, address indexed seller, uint256 amount);
    event AuctionCreated(uint256 indexed auctionId, address indexed seller, address indexed nft, uint256 tokenId, uint256 reservePrice, uint256 endTime);
    event Bid(uint256 indexed auctionId, address indexed bidder, uint256 amount, uint256 endTime);
    event AuctionSettled(uint256 indexed auctionId, address indexed winner, uint256 amount);
    event AuctionCancelled(uint256 indexed auctionId);
    event Withdrawn(address indexed account, uint256 amount);

    constructor(address _feeRecipient, uint256 _platformFeeBps) {
        require(_feeRecipient != address(0), "Fee recipient is zero address");
        require(_platformFeeBps <= MAX_BPS, "Fee above 100%");
        owner = msg.sender;
        feeRecipient = _feeRecipient;
        platformFeeBps = _platformFeeBps;
    }

    // =======================================================================
    // Fixed-price listings (NFT escrowed)
    // =======================================================================

    /// @notice List an NFT for a fixed price. The NFT moves into escrow here;
    ///         the caller must have approved this contract first.
    function list(address nft, uint256 tokenId, uint256 price) external returns (uint256 listingId) {
        require(price > 0, "Price must be > 0");
        require(listingOf[nft][tokenId] == 0 && auctionOf[nft][tokenId] == 0, "Already on the market");
        listingId = _nextListingId++;
        listings[listingId] = Listing(msg.sender, nft, tokenId, price, true);
        listingOf[nft][tokenId] = listingId;
        IERC721(nft).transferFrom(msg.sender, address(this), tokenId);
        emit Listed(listingId, msg.sender, nft, tokenId, price);
    }

    /// @notice Cancel a listing; the escrowed NFT returns to the seller.
    function cancelListing(uint256 listingId) external nonReentrant {
        Listing storage l = listings[listingId];
        require(l.active, "Listing not active");
        require(msg.sender == l.seller, "Only seller");
        l.active = false;
        listingOf[l.nft][l.tokenId] = 0;
        IERC721(l.nft).transferFrom(address(this), l.seller, l.tokenId);
        emit ListingCancelled(listingId);
    }

    /// @notice Buy a listing at exactly its price. Proceeds (seller / creator
    ///         royalty / platform fee) are credited as pull payments.
    function buy(uint256 listingId) external payable nonReentrant {
        Listing storage l = listings[listingId];
        require(l.active, "Listing not active");
        require(msg.value == l.price, "Wrong price");
        l.active = false;
        listingOf[l.nft][l.tokenId] = 0;
        _distribute(l.nft, l.tokenId, l.seller, l.price);
        IERC721(l.nft).transferFrom(address(this), msg.sender, l.tokenId);
        emit Sold(listingId, msg.sender, l.price);
    }

    // =======================================================================
    // Offers (ETH escrowed)
    // =======================================================================

    /// @notice Make an escrowed ETH offer on any token that is not currently
    ///         escrowed in a listing or auction here.
    /// @param durationSeconds how long the offer stays open
    function makeOffer(address nft, uint256 tokenId, uint256 durationSeconds) external payable returns (uint256 offerId) {
        require(msg.value > 0, "Offer must be > 0");
        require(durationSeconds > 0, "Duration must be > 0");
        require(listingOf[nft][tokenId] == 0 && auctionOf[nft][tokenId] == 0, "Token is escrowed in a sale");
        require(IERC721(nft).ownerOf(tokenId) != address(0), "Token does not exist");
        offerId = _nextOfferId++;
        uint256 expiry = block.timestamp + durationSeconds;
        offers[offerId] = Offer(msg.sender, nft, tokenId, msg.value, expiry, true);
        emit OfferMade(offerId, msg.sender, nft, tokenId, msg.value, expiry);
    }

    /// @notice Cancel an offer; the escrowed ETH becomes a pull payment
    ///         back to the offeror.
    function cancelOffer(uint256 offerId) external {
        Offer storage o = offers[offerId];
        require(o.active, "Offer not active");
        require(msg.sender == o.offeror, "Only offeror");
        o.active = false;
        pendingWithdrawals[o.offeror] += o.amount;
        emit OfferCancelled(offerId);
    }

    /// @notice The token's current owner accepts an open offer: the NFT goes
    ///         to the offeror, the escrowed ETH is split seller / royalty /
    ///         fee as pull payments.
    function acceptOffer(uint256 offerId) external nonReentrant {
        Offer storage o = offers[offerId];
        require(o.active, "Offer not active");
        require(block.timestamp <= o.expiry, "Offer expired");
        require(IERC721(o.nft).ownerOf(o.tokenId) == msg.sender, "Only token owner");
        o.active = false;
        _distribute(o.nft, o.tokenId, msg.sender, o.amount);
        IERC721(o.nft).transferFrom(msg.sender, o.offeror, o.tokenId);
        emit OfferAccepted(offerId, msg.sender, o.amount);
    }

    // =======================================================================
    // English auctions (NFT escrowed)
    // =======================================================================

    /// @notice Start an auction. The NFT moves into escrow here.
    /// @param durationSeconds bidding window from now
    function createAuction(address nft, uint256 tokenId, uint256 reservePrice, uint256 durationSeconds) external returns (uint256 auctionId) {
        require(reservePrice > 0, "Reserve must be > 0");
        require(durationSeconds > 0, "Duration must be > 0");
        require(listingOf[nft][tokenId] == 0 && auctionOf[nft][tokenId] == 0, "Already on the market");
        auctionId = _nextAuctionId++;
        uint256 endTime = block.timestamp + durationSeconds;
        auctions[auctionId] = Auction(msg.sender, nft, tokenId, reservePrice, endTime, address(0), 0, true, false);
        auctionOf[nft][tokenId] = auctionId;
        IERC721(nft).transferFrom(msg.sender, address(this), tokenId);
        emit AuctionCreated(auctionId, msg.sender, nft, tokenId, reservePrice, endTime);
    }

    /// @notice Bid on an auction. The first bid must meet the reserve; later
    ///         bids must beat the highest bid by at least MIN_INCREMENT_BPS.
    ///         The outbid bidder is refunded as a pull payment. A bid inside
    ///         the anti-snipe window extends the end time.
    function bid(uint256 auctionId) external payable {
        Auction storage a = auctions[auctionId];
        require(a.active && !a.settled, "Auction not active");
        require(block.timestamp < a.endTime, "Auction ended");
        if (a.highestBidder == address(0)) {
            require(msg.value >= a.reservePrice, "Below reserve");
        } else {
            uint256 minBid = a.highestBid + (a.highestBid * MIN_INCREMENT_BPS) / MAX_BPS;
            require(msg.value >= minBid, "Bid below minimum increment");
        }
        if (a.highestBidder != address(0)) {
            pendingWithdrawals[a.highestBidder] += a.highestBid; // pull refund
        }
        a.highestBidder = msg.sender;
        a.highestBid = msg.value;
        if (a.endTime - block.timestamp < ANTI_SNIPE_WINDOW) {
            a.endTime = block.timestamp + ANTI_SNIPE_WINDOW;
        }
        emit Bid(auctionId, msg.sender, msg.value, a.endTime);
    }

    /// @notice Settle after the end time: winner receives the NFT, proceeds
    ///         split as pull payments. With no bids the NFT returns to the
    ///         seller. Anyone may call settle.
    function settle(uint256 auctionId) external nonReentrant {
        Auction storage a = auctions[auctionId];
        require(a.active && !a.settled, "Auction not active");
        require(block.timestamp >= a.endTime, "Auction not ended");
        a.settled = true;
        a.active = false;
        auctionOf[a.nft][a.tokenId] = 0;
        if (a.highestBidder == address(0)) {
            IERC721(a.nft).transferFrom(address(this), a.seller, a.tokenId);
            emit AuctionSettled(auctionId, address(0), 0);
        } else {
            _distribute(a.nft, a.tokenId, a.seller, a.highestBid);
            IERC721(a.nft).transferFrom(address(this), a.highestBidder, a.tokenId);
            emit AuctionSettled(auctionId, a.highestBidder, a.highestBid);
        }
    }

    /// @notice Seller can cancel an auction that has received no bids.
    function cancelAuction(uint256 auctionId) external nonReentrant {
        Auction storage a = auctions[auctionId];
        require(a.active && !a.settled, "Auction not active");
        require(msg.sender == a.seller, "Only seller");
        require(a.highestBidder == address(0), "Bids already placed");
        a.active = false;
        a.settled = true;
        auctionOf[a.nft][a.tokenId] = 0;
        IERC721(a.nft).transferFrom(address(this), a.seller, a.tokenId);
        emit AuctionCancelled(auctionId);
    }

    // =======================================================================
    // Pull payments
    // =======================================================================

    /// @notice Claim everything credited to you (sale proceeds, royalties,
    ///         fees, refunds).
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        require(amount > 0, "Nothing to withdraw");
        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "Withdraw failed");
        emit Withdrawn(msg.sender, amount);
    }

    // =======================================================================
    // Internals
    // =======================================================================

    /// @dev Split a sale price into royalty (EIP-2981, if the token supports
    ///      it), platform fee, and seller proceeds — all as pull credits.
    function _distribute(address nft, uint256 tokenId, address seller, uint256 price) internal {
        uint256 royaltyAmt = 0;
        address royaltyTo = address(0);
        try IERC2981(nft).royaltyInfo(tokenId, price) returns (address receiver, uint256 amount) {
            if (receiver != address(0) && amount <= price) {
                royaltyTo = receiver;
                royaltyAmt = amount;
            }
        } catch {}
        uint256 fee = (price * platformFeeBps) / MAX_BPS;
        uint256 sellerAmt = price - royaltyAmt - fee;
        if (royaltyAmt > 0) pendingWithdrawals[royaltyTo] += royaltyAmt;
        if (fee > 0) pendingWithdrawals[feeRecipient] += fee;
        pendingWithdrawals[seller] += sellerAmt;
    }
}

interface IERC721 {
    function ownerOf(uint256 tokenId) external view returns (address);
    function transferFrom(address from, address to, uint256 tokenId) external;
}

interface IERC2981 {
    function royaltyInfo(uint256 tokenId, uint256 salePrice) external view returns (address receiver, uint256 royaltyAmount);
}

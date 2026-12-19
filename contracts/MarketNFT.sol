// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title MarketNFT
/// @notice A self-contained ERC-721 collection with EIP-2981 royalties.
///         The deployer is the collection creator: only the creator mints,
///         and the royalty receiver + rate are set at collection level in
///         the constructor (adjustable by the creator afterwards).
/// @dev Implements the core ERC-721 surface: balanceOf, ownerOf, approve,
///      getApproved, setApprovalForAll, isApprovedForAll, transferFrom and
///      safeTransferFrom (with the ERC-721 receiver check). NOT implemented:
///      ERC721Metadata tokenURI is a plain base-URI concatenation only,
///      no enumerable extension, no per-token royalty overrides.
///      Educational code — not audited.
contract MarketNFT {
    string public name;
    string public symbol;
    string public baseURI;

    address public immutable creator;
    address public royaltyReceiver;
    uint96 public royaltyBps; // basis points, 10000 = 100%

    uint256 private _nextTokenId = 1;

    mapping(uint256 => address) private _owners;
    mapping(address => uint256) private _balances;
    mapping(uint256 => address) private _tokenApprovals;
    mapping(address => mapping(address => bool)) private _operatorApprovals;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event RoyaltyUpdated(address receiver, uint96 bps);

    constructor(string memory _name, string memory _symbol, string memory _baseURI, address _royaltyReceiver, uint96 _royaltyBps) {
        require(_royaltyReceiver != address(0), "Royalty receiver is zero address");
        require(_royaltyBps <= 10000, "Royalty above 100%");
        creator = msg.sender;
        name = _name;
        symbol = _symbol;
        baseURI = _baseURI;
        royaltyReceiver = _royaltyReceiver;
        royaltyBps = _royaltyBps;
    }

    modifier onlyCreator() {
        require(msg.sender == creator, "Only creator");
        _;
    }

    // --- Minting -----------------------------------------------------------

    /// @notice Mint a new token to `to`. Only the collection creator.
    /// @return tokenId the id of the minted token (ids start at 1)
    function mint(address to) external onlyCreator returns (uint256 tokenId) {
        require(to != address(0), "Mint to zero address");
        tokenId = _nextTokenId++;
        _owners[tokenId] = to;
        _balances[to] += 1;
        emit Transfer(address(0), to, tokenId);
    }

    function totalMinted() external view returns (uint256) {
        return _nextTokenId - 1;
    }

    // --- ERC-721 reads -----------------------------------------------------

    function balanceOf(address owner) external view returns (uint256) {
        require(owner != address(0), "Balance of zero address");
        return _balances[owner];
    }

    function ownerOf(uint256 tokenId) public view returns (address) {
        address owner = _owners[tokenId];
        require(owner != address(0), "Token does not exist");
        return owner;
    }

    function tokenURI(uint256 tokenId) external view returns (string memory) {
        ownerOf(tokenId); // reverts for nonexistent tokens
        return string(abi.encodePacked(baseURI, _toString(tokenId)));
    }

    // --- Approvals ---------------------------------------------------------

    function approve(address to, uint256 tokenId) external {
        address owner = ownerOf(tokenId);
        require(msg.sender == owner || _operatorApprovals[owner][msg.sender], "Not owner or operator");
        _tokenApprovals[tokenId] = to;
        emit Approval(owner, to, tokenId);
    }

    function getApproved(uint256 tokenId) external view returns (address) {
        ownerOf(tokenId);
        return _tokenApprovals[tokenId];
    }

    function setApprovalForAll(address operator, bool approved) external {
        _operatorApprovals[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function isApprovedForAll(address owner, address operator) external view returns (bool) {
        return _operatorApprovals[owner][operator];
    }

    // --- Transfers ---------------------------------------------------------

    function transferFrom(address from, address to, uint256 tokenId) public {
        require(_isApprovedOrOwner(msg.sender, tokenId), "Not approved or owner");
        _transfer(from, to, tokenId);
    }

    function safeTransferFrom(address from, address to, uint256 tokenId) external {
        transferFrom(from, to, tokenId);
        require(_checkOnERC721Received(from, to, tokenId), "Transfer to non-receiver");
    }

    function _isApprovedOrOwner(address spender, uint256 tokenId) internal view returns (bool) {
        address owner = ownerOf(tokenId);
        return spender == owner || _tokenApprovals[tokenId] == spender || _operatorApprovals[owner][spender];
    }

    function _transfer(address from, address to, uint256 tokenId) internal {
        require(ownerOf(tokenId) == from, "From is not the owner");
        require(to != address(0), "Transfer to zero address");
        delete _tokenApprovals[tokenId];
        _balances[from] -= 1;
        _balances[to] += 1;
        _owners[tokenId] = to;
        emit Transfer(from, to, tokenId);
    }

    function _checkOnERC721Received(address from, address to, uint256 tokenId) private returns (bool) {
        if (to.code.length == 0) return true;
        try IERC721Receiver(to).onERC721Received(msg.sender, from, tokenId, "") returns (bytes4 retval) {
            return retval == IERC721Receiver.onERC721Received.selector;
        } catch {
            return false;
        }
    }

    // --- EIP-2981 royalties --------------------------------------------------

    /// @notice Creator can retune the collection-level royalty.
    function setRoyalty(address receiver, uint96 bps) external onlyCreator {
        require(receiver != address(0), "Royalty receiver is zero address");
        require(bps <= 10000, "Royalty above 100%");
        royaltyReceiver = receiver;
        royaltyBps = bps;
        emit RoyaltyUpdated(receiver, bps);
    }

    /// @notice EIP-2981: royalty owed on a sale of `tokenId` at `salePrice`.
    function royaltyInfo(uint256 tokenId, uint256 salePrice) external view returns (address receiver, uint256 royaltyAmount) {
        ownerOf(tokenId); // reverts for nonexistent tokens
        return (royaltyReceiver, (salePrice * royaltyBps) / 10000);
    }

    // --- ERC-165 ---------------------------------------------------------------

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 // ERC-165
            || interfaceId == 0x80ac58cd // ERC-721
            || interfaceId == 0x5b5e139f // ERC-721 Metadata
            || interfaceId == 0x2a55205a; // EIP-2981
    }

    function _toString(uint256 value) internal pure returns (string memory) {
        if (value == 0) return "0";
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) { digits++; temp /= 10; }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            digits -= 1;
            buffer[digits] = bytes1(uint8(48 + uint256(value % 10)));
            value /= 10;
        }
        return string(buffer);
    }
}

interface IERC721Receiver {
    function onERC721Received(address operator, address from, uint256 tokenId, bytes calldata data) external returns (bytes4);
}

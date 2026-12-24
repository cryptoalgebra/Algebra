// SPDX-License-Identifier: UNLICENSED
pragma solidity =0.8.26;

import './MockTimeNonfungiblePositionManager.sol';
import '@openzeppelin/contracts/token/ERC20/ERC20.sol';

contract PositionGuardTest is MockTimeNonfungiblePositionManager {
    constructor(
        address factory,
        address wrapped,
        address descriptor,
        address deployer
    ) MockTimeNonfungiblePositionManager(factory, wrapped, descriptor, deployer) {}

    function guardEntered() external view returns (bool) {
        return _reentrancyGuardEntered();
    }

    function guardedMulticall(bytes[] calldata calls) external nonReentrant {
        this.multicall(calls);
    }
}

contract PositionGuardPlugin {
    bool public observedLock;
    bool public observedIncreaseLock;
    bool public observedDecreaseLock;
    bool public observedCollectLock;

    function beforeModifyPosition(
        address sender,
        address,
        int24,
        int24,
        int128,
        bytes calldata
    ) external returns (bytes4) {
        observedLock = PositionGuardTest(payable(sender)).guardEntered();
        return this.beforeModifyPosition.selector;
    }

    function afterModifyPosition(
        address sender,
        address,
        int24,
        int24,
        int128 delta,
        uint256,
        uint256,
        bytes calldata
    ) external returns (bytes4) {
        bool locked = PositionGuardTest(payable(sender)).guardEntered();
        if (delta > 0) observedIncreaseLock = locked;
        if (delta < 0) observedDecreaseLock = locked;
        if (delta == 0) observedCollectLock = locked;
        return this.afterModifyPosition.selector;
    }
}

contract PositionGuardToken is ERC20 {
    bool public observedLock;

    constructor() ERC20('Guard token', 'GUARD') {
        _mint(msg.sender, 1 ether);
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool) {
        observedLock = PositionGuardTest(payable(msg.sender)).guardEntered();
        return super.transferFrom(from, to, amount);
    }
}

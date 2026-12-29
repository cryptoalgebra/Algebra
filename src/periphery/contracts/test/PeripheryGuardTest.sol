// SPDX-License-Identifier: UNLICENSED
pragma solidity =0.8.26;

import '@openzeppelin/contracts/token/ERC20/ERC20.sol';
import '@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol';
import '../interfaces/IMulticall.sol';
import '../SwapRouter.sol';
import '../V3Migrator.sol';
import './MockTimeNonfungiblePositionManager.sol';

abstract contract GuardTestBase is ReentrancyGuardTransient {
    function guardEntered() external view returns (bool) {
        return _reentrancyGuardEntered();
    }

    function guardedMulticall(bytes[] calldata calls) external nonReentrant {
        IMulticall(address(this)).multicall(calls);
    }
}

contract PositionGuardTest is MockTimeNonfungiblePositionManager, GuardTestBase {
    constructor(
        address factory,
        address wrapped,
        address descriptor,
        address deployer
    ) MockTimeNonfungiblePositionManager(factory, wrapped, descriptor, deployer) {}
}

contract RouterGuardTest is SwapRouter, GuardTestBase {
    constructor(address factory, address wrapped, address deployer) SwapRouter(factory, wrapped, deployer) {}

    // Both attempts run in one transaction so transaction-end cleanup cannot mask a stuck lock.
    function retryUnwrap(address recipient, uint256 minimum, uint256 fallbackMinimum) external {
        try this.unwrapWNativeToken(minimum, recipient) {
            revert('Expected first unwrap to fail');
        } catch Error(string memory reason) {
            require(keccak256(bytes(reason)) == keccak256('Insufficient WNativeToken'), 'Unexpected failure');
        }
        this.unwrapWNativeToken(fallbackMinimum, recipient);
    }
}

contract MigratorGuardTest is V3Migrator, GuardTestBase {
    constructor(
        address factory,
        address wrapped,
        address manager,
        address deployer
    ) V3Migrator(factory, wrapped, manager, deployer) {}
}

/// @dev Observe a specific guard even when the hook is reached through another contract.
contract GuardObserver {
    GuardTestBase private immutable target;

    event GuardState(bytes4 indexed hook, bool entered);
    event PositionGuardState(int128 delta, bool entered);
    event BurnData(bytes4 hook, int128 delta, bytes data);

    constructor(GuardTestBase _target) {
        target = _target;
    }

    function _observe() private {
        emit GuardState(msg.sig, target.guardEntered());
    }

    function beforeInitialize(address, uint160) external returns (bytes4) {
        _observe();
        return this.beforeInitialize.selector;
    }

    function beforeModifyPosition(
        address,
        address,
        int24,
        int24,
        int128 delta,
        bytes calldata data
    ) external returns (bytes4) {
        if (delta <= 0) emit BurnData(msg.sig, delta, data);
        _observe();
        return this.beforeModifyPosition.selector;
    }

    function afterModifyPosition(
        address,
        address,
        int24,
        int24,
        int128 delta,
        uint256,
        uint256,
        bytes calldata data
    ) external returns (bytes4) {
        if (delta <= 0) emit BurnData(msg.sig, delta, data);
        emit PositionGuardState(delta, target.guardEntered());
        return this.afterModifyPosition.selector;
    }

    function beforeSwap(
        address,
        address,
        bool,
        int256,
        uint160,
        bool,
        bytes calldata
    ) external returns (uint256, bytes4, uint24) {
        _observe();
        return (0, this.beforeSwap.selector, 0);
    }

    function afterSwap(
        address,
        address,
        bool,
        int256,
        uint160,
        int256,
        int256,
        uint256,
        bytes calldata
    ) external returns (bytes4) {
        _observe();
        return this.afterSwap.selector;
    }

    receive() external payable {
        _observe();
    }
}

contract GuardToken is ERC20 {
    event PaymentGuardState(bool entered);

    constructor() ERC20('Guard token', 'GUARD') {
        _mint(msg.sender, 1 ether);
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool) {
        emit PaymentGuardState(GuardTestBase(msg.sender).guardEntered());
        return super.transferFrom(from, to, amount);
    }
}

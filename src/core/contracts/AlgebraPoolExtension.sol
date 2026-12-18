// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.26;
pragma abicoder v1;

import './base/AlgebraPoolBase.sol';
import './base/ReentrancyGuard.sol';

import './libraries/Constants.sol';
import './libraries/Plugins.sol';
import './libraries/TickMath.sol';

import './interfaces/IAlgebraFactory.sol';
import './interfaces/plugin/IAlgebraPlugin.sol';

/// @title Algebra pool extension
/// @notice Contains pool initialization and permissioned setter logic, called via delegatecall from pool
/// @dev The pool immutables except `factory` are zero here, see `_getDeployParameters`
/// @dev Version: Algebra Integral 1.3
contract AlgebraPoolExtension is AlgebraPoolBase, ReentrancyGuard {
  using Plugins for uint16;
  using Plugins for bytes4;

  /// @dev Deployed by the factory, which is `msg.sender` here. The extension needs only `factory`, for the permission checks.
  /// It is shared by all pools, so logic that needs the tokens or other pool immutables (e.g. flash) cannot be moved here as is
  function _getDeployParameters() internal view virtual override returns (address, address, address, address, address, address) {
    return (address(0), msg.sender, address(0), address(0), address(0), address(0));
  }

  /// @inheritdoc IAlgebraPoolActions
  function initialize(uint160 initialPrice) external override {
    int24 tick = TickMath.getTickAtSqrtRatio(initialPrice); // getTickAtSqrtRatio checks validity of initialPrice inside
    if (globalState.price != 0) revert alreadyInitialized(); // after initialization, the price can never become zero
    globalState.price = initialPrice;
    globalState.tick = tick;
    emit Initialize(initialPrice, tick);

    if (plugin != address(0)) {
      IAlgebraPlugin(plugin).beforeInitialize(msg.sender, initialPrice).shouldReturn(IAlgebraPlugin.beforeInitialize.selector);
    }

    (uint16 _communityFee, int24 _tickSpacing, uint16 _fee) = _getDefaultConfiguration();

    _setFee(_fee);
    _setTickSpacing(_tickSpacing);
    if (_communityFee != 0 && communityVault == address(0)) revert invalidNewCommunityFee(); // the pool should not accumulate a community fee without a vault
    _setCommunityFee(_communityFee);

    if (globalState.pluginConfig.hasFlag(Plugins.AFTER_INIT_FLAG)) {
      IAlgebraPlugin(plugin).afterInitialize(msg.sender, initialPrice, tick).shouldReturn(IAlgebraPlugin.afterInitialize.selector);
    }
  }

  // Stub implementations for interface methods that remain in AlgebraPool
  function mint(address, address, int24, int24, uint128, bytes calldata) external pure override returns (uint256, uint256, uint128) {
    revert notAllowed();
  }
  function burn(int24, int24, uint128, bytes calldata) external pure override returns (uint256, uint256) {
    revert notAllowed();
  }
  function collect(address, int24, int24, uint128, uint128) external pure override returns (uint128, uint128) {
    revert notAllowed();
  }
  function swap(address, bool, int256, uint160, bytes calldata) external pure override returns (int256, int256) {
    revert notAllowed();
  }
  function swapWithPaymentInAdvance(address, address, bool, int256, uint160, bytes calldata) external pure override returns (int256, int256) {
    revert notAllowed();
  }
  function flash(address, uint256, uint256, bytes calldata) external pure override {
    revert notAllowed();
  }
  function sync() external pure override {
    revert notAllowed();
  }
  function skim() external pure override {
    revert notAllowed();
  }
  function claimCommunityFee() external pure override returns (uint128, uint128) {
    revert notAllowed();
  }
  function getReserves() external pure override returns (uint128, uint128) {
    revert notAllowed();
  }
  function positions(bytes32) external pure override returns (uint256, uint256, uint256, uint128, uint128) {
    revert notAllowed();
  }
  function tickTreeRoot() external pure override returns (uint32) {
    revert notAllowed();
  }
  function tickTreeSecondLayer(int16) external pure override returns (uint256) {
    revert notAllowed();
  }

  function _addOrRemoveTicks(int24, int24, bool, bool, int24, bool) internal pure override {
    revert notAllowed();
  }

  /// @dev using function to save bytecode
  function _checkIfAdministrator() private view {
    if (!IAlgebraFactory(factory).hasRoleOrOwner(Constants.POOLS_ADMINISTRATOR_ROLE, msg.sender)) revert notAllowed();
  }

  // permissioned actions use reentrancy lock to prevent call from callback (to keep the correct order of events, etc.)

  function setCommunityFee(uint16 newCommunityFee) external override onlyUnlocked {
    if (msg.sender != IAlgebraFactory(factory).algebraFeeManager()) revert notAllowed();
    if (
      newCommunityFee > Constants.MAX_COMMUNITY_FEE ||
      newCommunityFee == globalState.communityFee ||
      (newCommunityFee != 0 && communityVault == address(0))
    ) revert invalidNewCommunityFee();
    _setCommunityFee(newCommunityFee);
  }

  function setFeeMode(uint8 newFeeMode) external override onlyUnlocked {
    _checkIfAdministrator();
    if (newFeeMode > Constants.MAX_FEE_MODE || newFeeMode == feeMode) revert invalidNewFeeMode();
    _setFeeMode(newFeeMode);
  }

  function setTickSpacing(int24 newTickSpacing) external override onlyUnlocked {
    _checkIfAdministrator();
    if (newTickSpacing <= 0 || newTickSpacing > Constants.MAX_TICK_SPACING || tickSpacing == newTickSpacing) revert invalidNewTickSpacing();
    _setTickSpacing(newTickSpacing);
  }

  function setPlugin(address newPluginAddress) external override onlyUnlocked {
    _checkIfAdministrator();
    _setPluginConfig(0);
    _setPlugin(newPluginAddress);
  }

  function setPluginConfig(uint16 newConfig) external override onlyUnlocked {
    address _plugin = plugin;
    if (_plugin == address(0)) revert pluginIsNotConnected();
    if (msg.sender != _plugin) _checkIfAdministrator();
    // the dynamic fee is returned from the beforeSwap hook
    if (newConfig.hasFlag(Plugins.DYNAMIC_FEE) && !newConfig.hasFlag(Plugins.BEFORE_SWAP_FLAG)) revert invalidNewPluginConfig();
    // the amount deltas are returned from the beforeSwap and afterSwapCalculation hooks
    if (newConfig.hasFlag(Plugins.AMOUNT_DELTAS_FLAG) && !newConfig.hasFlag(Plugins.BEFORE_SWAP_FLAG | Plugins.AFTER_SWAP_CALCULATION_FLAG))
      revert invalidNewPluginConfig();
    _setPluginConfig(newConfig);
  }

  function setCommunityVault(address newCommunityVault) external override onlyUnlocked {
    // the factory sets the initial vault, after that only the Algebra fee manager can change it
    if (msg.sender != factory && msg.sender != IAlgebraFactory(factory).algebraFeeManager()) revert notAllowed();
    if (newCommunityVault == address(0) && globalState.communityFee != 0) _setCommunityFee(0);
    _setCommunityFeeVault(newCommunityVault);
  }

  function setFee(uint16 newFee) external override {
    _checkIfAdministrator();
    bool isDynamicFeeEnabled = globalState.pluginConfig.hasFlag(Plugins.DYNAMIC_FEE);
    if (!globalState.unlocked) revert locked();
    if (isDynamicFeeEnabled) revert dynamicFeeActive();
    _setFee(newFee);
  }

  function setTickFees(uint64[] calldata newTickFees, uint16 currentFee) external override onlyUnlocked {
    if (msg.sender != plugin) _checkIfAdministrator();
    if (globalState.pluginConfig.hasFlag(Plugins.DYNAMIC_FEE)) revert dynamicFeeActive();
    if (newTickFees.length == 0) revert invalidTickFees();

    for (uint256 i; i < newTickFees.length; ++i) {
      uint64 entry = newTickFees[i];
      int24 tick = int24(uint24(entry));
      uint16 feeBelow = uint16(entry >> 24);
      uint16 feeAbove = uint16(entry >> 40);
      bool hasCustomFee = entry >> 56 == 1;
      // Only the tick index may be set when clearing a custom fee
      if (!hasCustomFee && entry >> 24 != 0) revert invalidTickFees();

      TickManagement.Tick storage data = _ticks[tick];
      if (data.liquidityTotal == 0) revert tickIsNotInitialized();
      (data.feeBelow, data.feeAbove, data.hasCustomFee) = (feeBelow, feeAbove, hasCustomFee);
      emit TickFees(tick, feeBelow, feeAbove, hasCustomFee);
    }

    _setFee(currentFee);
  }
}

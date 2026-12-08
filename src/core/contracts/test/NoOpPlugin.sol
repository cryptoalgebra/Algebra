// SPDX-License-Identifier: UNLICENSED
pragma solidity =0.8.26;

import '../interfaces/plugin/IAlgebraPlugin.sol';
import '../interfaces/plugin/IAlgebraDynamicFeePlugin.sol';
import '../interfaces/IAlgebraPool.sol';
import '../interfaces/IERC20Minimal.sol';
import '../libraries/Constants.sol';
import '../libraries/FullMath.sol';
import '../libraries/Plugins.sol';
import '../libraries/SafeTransfer.sol';

/// @title Algebra Integral 1.3 no-op plugin
/// @notice A minimal plugin that uses every hook of the pool: a fixed dynamic fee, amount deltas and fee accounting.
/// It is a reference implementation only, NOT for production: the logic is a placeholder, to be replaced with real logic
/// based on the DEX requirements
/// @dev Rules that any plugin has to follow:
/// - every hook checks that it is called by its pool
/// - `afterSwapCalculation` and `afterCross` are called while the pool is locked, so they can only read and write the plugin state
/// - the deltas and the dynamic fee must be zero if the corresponding flags are disabled in the pool, otherwise the swap reverts.
/// The pool administrator can change the config, so the plugin reads it from the pool instead of relying on its own copy
contract NoOpPlugin is IAlgebraPlugin, IAlgebraDynamicFeePlugin {
  using Plugins for uint16;

  /// @notice The pool this plugin is attached to
  address public immutable pool;
  address public immutable token0;
  address public immutable token1;

  /// @notice The address that receives the amounts collected through the deltas
  address public immutable feeRecipient;

  /// @inheritdoc IAlgebraPlugin
  uint16 public immutable override defaultPluginConfig;

  /// @notice The fee applied to every swap if the dynamic fee is enabled, in hundredths of a bip (1e-6)
  uint24 public immutable swapFee;

  /// @notice The share of the swap amounts that goes to the plugin through the deltas, in 1e-6
  uint24 public immutable deltaShare;

  /// @notice The swap fee seen by the plugin, in the fee token of each swap (see `feeMode` in the pool).
  /// The sum of the fees from `afterCross` and `afterSwap` is the whole swap fee, before the community fee deduction
  uint256 public totalSwapFee;

  /// @notice The number of initialized ticks crossed by swaps
  uint256 public crossedTicks;

  event DeltasCollected(uint256 amount0, uint256 amount1);

  error onlyPool();
  error invalidParameters();

  modifier fromPool() {
    if (msg.sender != pool) revert onlyPool();
    _;
  }

  constructor(address _pool, address _token0, address _token1, address _feeRecipient, uint16 _config, uint24 _swapFee, uint24 _deltaShare) {
    // a delta can never take the whole amount: the pool reverts on such amountInDecrease
    if (_swapFee >= Constants.FEE_DENOMINATOR || _deltaShare >= Constants.FEE_DENOMINATOR || _feeRecipient == address(0)) revert invalidParameters();
    (pool, token0, token1, feeRecipient) = (_pool, _token0, _token1, _feeRecipient);
    (defaultPluginConfig, swapFee, deltaShare) = (_config, _swapFee, _deltaShare);
  }

  /// @notice Sends the amounts collected through the deltas to the fee recipient
  /// @dev Permissionless, the recipient is fixed. Not called from the hooks to keep them free of transfers
  function collectDeltas() external returns (uint256 amount0, uint256 amount1) {
    amount0 = IERC20Minimal(token0).balanceOf(address(this));
    amount1 = IERC20Minimal(token1).balanceOf(address(this));
    if (amount0 > 0) SafeTransfer.safeTransfer(token0, feeRecipient, amount0);
    if (amount1 > 0) SafeTransfer.safeTransfer(token1, feeRecipient, amount1);
    emit DeltasCollected(amount0, amount1);
  }

  /// @inheritdoc IAlgebraDynamicFeePlugin
  /// @dev The same fee as in `beforeSwap`
  function getSwapFee(address, address, bool, int256, uint160, bool, bytes calldata) external view override returns (uint24) {
    return swapFee;
  }

  // ###### HOOKS ######

  /// @dev Sets the plugin config in the pool. The pool allows its plugin to do it, and the pool is not initialized yet
  function beforeInitialize(address, uint160) external override fromPool returns (bytes4) {
    IAlgebraPool(pool).setPluginConfig(defaultPluginConfig);
    return IAlgebraPlugin.beforeInitialize.selector;
  }

  function afterInitialize(address, uint160, int24) external view override fromPool returns (bytes4) {
    return IAlgebraPlugin.afterInitialize.selector;
  }

  /// @dev Called while the pool is unlocked, before the position is changed. No calls to the pool or the position manager here
  function beforeModifyPosition(address, address, int24, int24, int128, bytes calldata) external view override fromPool returns (bytes4) {
    return IAlgebraPlugin.beforeModifyPosition.selector;
  }

  /// @dev Called while the pool is unlocked, but before the caller (e.g. the position manager) updates its own state.
  /// No calls to the pool or the position manager here
  function afterModifyPosition(
    address,
    address,
    int24,
    int24,
    int128,
    uint256,
    uint256,
    bytes calldata
  ) external view override fromPool returns (bytes4) {
    return IAlgebraPlugin.afterModifyPosition.selector;
  }

  /// @dev Returns the fee for this swap and takes a share of the exactIn input
  function beforeSwap(
    address,
    address,
    bool,
    int256 amountRequired,
    uint160,
    bool,
    bytes calldata
  ) external view override fromPool returns (uint256 amountInDecrease, bytes4, uint24 feeOverride) {
    uint16 config = _poolConfig();

    if (config.hasFlag(Plugins.DYNAMIC_FEE)) feeOverride = swapFee;

    // in swapWithPaymentInAdvance amountRequired is the amount actually received by the pool
    if (amountRequired > 0 && config.hasFlag(Plugins.AMOUNT_DELTAS_FLAG)) amountInDecrease = _share(uint256(amountRequired));

    return (amountInDecrease, IAlgebraPlugin.beforeSwap.selector, feeOverride);
  }

  /// @dev Called while the pool is locked, with the amounts of the swap math. Takes a share of the exactIn output
  /// or adds a share on top of the exactOut input
  function afterSwapCalculation(
    address,
    address,
    bool zeroToOne,
    int256 amountRequired,
    uint160,
    int256 amount0,
    int256 amount1,
    bytes calldata
  ) external view override fromPool returns (bytes4, uint256 amountInIncrease, uint256 amountOutDecrease) {
    if (_poolConfig().hasFlag(Plugins.AMOUNT_DELTAS_FLAG)) {
      (int256 amountIn, int256 amountOut) = zeroToOne ? (amount0, amount1) : (amount1, amount0);

      // exactIn swaps can only decrease the output, exactOut swaps can only increase the input
      if (amountRequired > 0) {
        if (amountOut < 0) amountOutDecrease = _share(uint256(-amountOut));
      } else if (amountIn > 0) amountInIncrease = _share(uint256(amountIn));
    }

    return (IAlgebraPlugin.afterSwapCalculation.selector, amountInIncrease, amountOutDecrease);
  }

  /// @dev Called while the pool is locked, before the price and liquidity are updated. Gets the fee up to the crossed tick
  function afterCross(bool, uint256, uint256 feeStepAmount, int24, int128, uint128) external override fromPool returns (bytes4) {
    totalSwapFee += feeStepAmount;
    crossedTicks++;
    return IAlgebraPlugin.afterCross.selector;
  }

  /// @dev Gets the fee after the last crossed tick, or the whole fee if `afterCross` is disabled
  function afterSwap(
    address,
    address,
    bool,
    int256,
    uint160,
    int256,
    int256,
    uint256 feeAmount,
    bytes calldata
  ) external override fromPool returns (bytes4) {
    totalSwapFee += feeAmount;
    return IAlgebraPlugin.afterSwap.selector;
  }

  function beforeFlash(address, address, uint256, uint256, bytes calldata) external view override fromPool returns (bytes4) {
    return IAlgebraPlugin.beforeFlash.selector;
  }

  function afterFlash(address, address, uint256, uint256, uint256, uint256, bytes calldata) external view override fromPool returns (bytes4) {
    return IAlgebraPlugin.afterFlash.selector;
  }

  function _poolConfig() private view returns (uint16 config) {
    (, , , config, , ) = IAlgebraPool(pool).globalState();
  }

  function _share(uint256 amount) private view returns (uint256) {
    return FullMath.mulDiv(amount, deltaShare, Constants.FEE_DENOMINATOR);
  }
}

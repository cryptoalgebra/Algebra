// SPDX-License-Identifier: UNLICENSED
pragma solidity =0.8.26;

import '../interfaces/plugin/IAlgebraPluginFactory.sol';
import './NoOpPlugin.sol';

/// @title Algebra Integral 1.3 no-op plugin factory
/// @notice Deploys a `NoOpPlugin` for every new pool. It is a reference implementation only, NOT for production:
/// to be replaced with real logic based on the DEX requirements
/// @dev Set as `defaultPluginFactory` in the Algebra factory. The plugin parameters are fixed for all pools
contract NoOpPluginFactory is IAlgebraPluginFactory {
  /// @notice The Algebra factory, the only allowed caller of the hooks
  address public immutable algebraFactory;

  address public immutable feeRecipient;
  uint16 public immutable pluginConfig;
  uint24 public immutable swapFee;
  uint24 public immutable deltaShare;

  mapping(address pool => address plugin) public pluginByPool;

  error onlyAlgebraFactory();

  constructor(address _algebraFactory, address _feeRecipient, uint16 _pluginConfig, uint24 _swapFee, uint24 _deltaShare) {
    (algebraFactory, feeRecipient) = (_algebraFactory, _feeRecipient);
    (pluginConfig, swapFee, deltaShare) = (_pluginConfig, _swapFee, _deltaShare);
  }

  /// @inheritdoc IAlgebraPluginFactory
  /// @dev Called before the pool is deployed, so the plugin gets the tokens from the parameters, not from the pool
  function beforeCreatePoolHook(
    address pool,
    address,
    address,
    address token0,
    address token1,
    bytes calldata
  ) external override returns (address plugin) {
    if (msg.sender != algebraFactory) revert onlyAlgebraFactory();
    plugin = address(new NoOpPlugin(pool, token0, token1, feeRecipient, pluginConfig, swapFee, deltaShare));
    pluginByPool[pool] = plugin;
  }

  /// @inheritdoc IAlgebraPluginFactory
  function afterCreatePoolHook(address, address, address) external view override {
    if (msg.sender != algebraFactory) revert onlyAlgebraFactory();
  }
}

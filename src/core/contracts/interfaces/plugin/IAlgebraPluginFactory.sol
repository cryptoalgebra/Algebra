// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity >=0.5.0;

/// @title An interface for a contract that is capable of deploying Algebra plugins
/// @dev Such a factory can be used for automatic plugin creation for new pools.
interface IAlgebraPluginFactory {
  /// @notice Deploys a plugin before the pool is created
  /// @param pool The predicted address of the new pool
  /// @param creator The caller of AlgebraFactory.createPool
  /// @param poolNonce The zero-based nonce assigned by the factory for this token pair
  /// @param token0 The first token in address order
  /// @param token1 The second token in address order
  /// @param data Data for plugin creation
  /// @return plugin The address of the new plugin
  function beforeCreatePoolHook(
    address pool,
    address creator,
    uint160 poolNonce,
    address token0,
    address token1,
    bytes calldata data
  ) external returns (address plugin);

  /// @notice Called after the pool is created
  /// @param plugin The plugin address
  /// @param pool The address of the new pool
  /// @param poolNonce The zero-based nonce assigned by the factory for this token pair
  function afterCreatePoolHook(address plugin, address pool, uint160 poolNonce) external;
}

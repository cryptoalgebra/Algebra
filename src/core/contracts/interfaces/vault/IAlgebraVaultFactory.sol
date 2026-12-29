// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity >=0.5.0;

/// @title The interface for the Algebra Vault Factory
/// @notice This contract can be used for automatic vaults creation
/// @dev Version: Algebra Integral
interface IAlgebraVaultFactory {
  /// @notice returns address of the community fee vault for the pool
  /// @param pool the address of Algebra Integral pool
  /// @return communityFeeVault the address of community fee vault
  function getVaultForPool(address pool) external view returns (address communityFeeVault);

  /// @notice Creates the community fee vault for the pool if needed
  /// @param pool The address of the new pool
  /// @param creator The caller of AlgebraFactory.createPool
  /// @param poolNonce The zero-based nonce assigned by the factory for this token pair
  /// @param token0 The first token in address order
  /// @param token1 The second token in address order
  /// @return communityFeeVault The address of the community fee vault
  function createVaultForPool(
    address pool,
    address creator,
    uint160 poolNonce,
    address token0,
    address token1
  ) external returns (address communityFeeVault);
}

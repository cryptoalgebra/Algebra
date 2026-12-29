// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.26;
pragma abicoder v1;

import '../interfaces/vault/IAlgebraVaultFactory.sol';

/// @title Algebra vault factory stub
/// @notice This contract is used to set AlgebraCommunityVault as communityVault in new pools
contract FaultyVaultFactoryStub is IAlgebraVaultFactory {
  event CreateVault(address pool, address creator, uint160 poolNonce, address token0, address token1);

  /// @notice the address of AlgebraCommunityVault
  address public immutable defaultAlgebraCommunityVault;

  constructor(address _algebraCommunityVault) {
    defaultAlgebraCommunityVault = _algebraCommunityVault;
  }

  /// @inheritdoc IAlgebraVaultFactory
  function getVaultForPool(address) external view override returns (address) {
    return defaultAlgebraCommunityVault;
  }

  /// @inheritdoc IAlgebraVaultFactory
  function createVaultForPool(address pool, address creator, uint160 poolNonce, address token0, address token1) external override returns (address) {
    emit CreateVault(pool, creator, poolNonce, token0, token1);
    return defaultAlgebraCommunityVault;
  }
}

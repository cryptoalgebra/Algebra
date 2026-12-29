// SPDX-License-Identifier: UNLICENSED
pragma solidity =0.8.26;
pragma abicoder v1;

import '../interfaces/plugin/IAlgebraPluginFactory.sol';
import './MockPoolPlugin.sol';

// used for testing time dependent behavior
contract MockDefaultPluginFactory is IAlgebraPluginFactory {
  mapping(address => address) public pluginsForPools;

  event BeforeCreatePool(address pool, address creator, uint160 poolNonce, address token0, address token1, bytes data);
  event AfterCreatePool(address plugin, address pool, uint160 poolNonce);

  function beforeCreatePoolHook(
    address pool,
    address creator,
    uint160 poolNonce,
    address token0,
    address token1,
    bytes calldata data
  ) external override returns (address plugin) {
    emit BeforeCreatePool(pool, creator, poolNonce, token0, token1, data);

    plugin = address(new MockPoolPlugin(pool));
    pluginsForPools[pool] = plugin;
  }

  function afterCreatePoolHook(address plugin, address pool, uint160 poolNonce) external override {
    emit AfterCreatePool(plugin, pool, poolNonce);
  }
}

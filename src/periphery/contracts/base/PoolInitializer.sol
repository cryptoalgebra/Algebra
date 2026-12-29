// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity =0.8.26;

import '@cryptoalgebra/integral-core/contracts/interfaces/IAlgebraFactory.sol';
import '@cryptoalgebra/integral-core/contracts/interfaces/IAlgebraPool.sol';
import '@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol';
import './PeripheryImmutableState.sol';
import '../interfaces/IPoolInitializer.sol';

import '../libraries/PoolInteraction.sol';

/// @title Creates and initializes Algebra Pools
/// @dev Credit to Uniswap Labs under GPL-2.0-or-later license:
/// https://github.com/Uniswap/v3-periphery
abstract contract PoolInitializer is IPoolInitializer, PeripheryImmutableState, ReentrancyGuardTransient {
    using PoolInteraction for IAlgebraPool;

    /// @inheritdoc IPoolInitializer
    function createAndInitializePoolIfNecessary(
        address token0,
        address token1,
        uint160 poolNonce,
        uint160 sqrtPriceX96,
        bytes calldata data
    ) external payable override nonReentrant returns (address pool) {
        require(token0 < token1, 'Invalid order of tokens');

        IAlgebraFactory _factory = IAlgebraFactory(factory);

        pool = _factory.poolByNonce(token0, token1, poolNonce);
        if (pool == address(0)) return _createAndInitializePool(token0, token1, poolNonce, sqrtPriceX96, data);
        if (IAlgebraPool(pool)._getSqrtPrice() == 0) IAlgebraPool(pool).initialize(sqrtPriceX96);
    }

    /// @inheritdoc IPoolInitializer
    function createAndInitializePool(
        address token0,
        address token1,
        uint160 expectedNonce,
        uint160 sqrtPriceX96,
        bytes calldata data
    ) external payable override nonReentrant returns (address pool) {
        require(token0 < token1, 'Invalid order of tokens');
        return _createAndInitializePool(token0, token1, expectedNonce, sqrtPriceX96, data);
    }

    function _createAndInitializePool(
        address token0,
        address token1,
        uint160 expectedNonce,
        uint160 sqrtPriceX96,
        bytes calldata data
    ) private returns (address pool) {
        IAlgebraFactory _factory = IAlgebraFactory(factory);
        require(_factory.poolCount(token0, token1) == expectedNonce, 'Unexpected pool nonce');
        pool = _factory.createPool(token0, token1, data);
        IAlgebraPool(pool).initialize(sqrtPriceX96);
    }
}

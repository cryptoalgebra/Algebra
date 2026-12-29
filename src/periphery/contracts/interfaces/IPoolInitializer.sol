// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity >=0.7.5;
pragma abicoder v2;

/// @title Creates and initializes Algebra Pools
/// @notice Provides a method for creating and initializing a pool, if necessary, for bundling with other methods that
/// require the pool to exist.
/// @dev Credit to Uniswap Labs under GPL-2.0-or-later license:
/// https://github.com/Uniswap/v3-periphery
interface IPoolInitializer {
    /// @notice Creates a new pool if it does not exist, then initializes if not initialized
    /// @dev Reuses an existing price if initialized. The plugin data is used only when creating a pool.
    /// @param token0 The contract address of token0 of the pool
    /// @param token1 The contract address of token1 of the pool
    /// @param poolNonce The nonce of an existing pool or the next nonce for the pair
    /// @param sqrtPriceX96 The initial square root price of the pool as a Q64.96 value
    /// @param data Data for plugin initialization
    /// @return pool The address of the selected pool
    function createAndInitializePoolIfNecessary(
        address token0,
        address token1,
        uint160 poolNonce,
        uint160 sqrtPriceX96,
        bytes calldata data
    ) external payable returns (address pool);

    /// @notice Creates and initializes a fresh pool or reverts if the expected nonce is stale.
    /// @dev In a multicall, pass the same nonce to mint to target the newly created pool.
    /// @param token0 The first token in address order
    /// @param token1 The second token in address order
    /// @param expectedNonce The expected pool count for the pair before creation
    /// @param sqrtPriceX96 The initial square root price as a Q64.96 value
    /// @param data Data for plugin creation
    /// @return pool The address of the newly created pool
    function createAndInitializePool(
        address token0,
        address token1,
        uint160 expectedNonce,
        uint160 sqrtPriceX96,
        bytes calldata data
    ) external payable returns (address pool);
}

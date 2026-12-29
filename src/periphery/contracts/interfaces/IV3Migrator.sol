// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity >=0.7.5;
pragma abicoder v2;

import './IMulticall.sol';
import './ISelfPermit.sol';
import './IPoolInitializer.sol';

/// @title Algebra Migrator
/// @notice Enables migration of liquidity from Uniswap v2-compatible pairs into Algebra pools
/// @dev Credit to Uniswap Labs under GPL-2.0-or-later license:
/// https://github.com/Uniswap/v3-periphery
interface IV3Migrator is IMulticall, ISelfPermit, IPoolInitializer {
    struct MigrateParams {
        address pair; // the Uniswap v2-compatible pair
        uint256 liquidityToMigrate; // expected to be balanceOf(msg.sender)
        uint8 percentageToMigrate; // represented as a numerator over 100
        address token0;
        address token1;
        uint160 poolNonce;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Min; // must be discounted by percentageToMigrate
        uint256 amount1Min; // must be discounted by percentageToMigrate
        address recipient;
        uint256 deadline;
        bool refundAsNative;
    }

    /// @notice Migrates liquidity to Algebra by burning v2 liquidity and minting a new position for Algebra
    /// @dev `amount0Min` and `amount1Min` set lower bounds on the token amounts used to mint the new position.
    /// Set each minimum based on the expected amount after applying `percentageToMigrate` and your slippage tolerance.
    /// A zero minimum allows any amount of that token, including zero. If the pool price moves into the selected
    /// range before execution, the migration may use both tokens.
    /// @param params The params necessary to migrate v2 liquidity, encoded as `MigrateParams` in calldata
    function migrate(MigrateParams calldata params) external;
}

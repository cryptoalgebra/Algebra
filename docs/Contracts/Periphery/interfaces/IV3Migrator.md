

# IV3Migrator


Algebra Migrator

Enables migration of liquidity from Uniswap v2-compatible pairs into Algebra pools

*Developer note: Credit to Uniswap Labs under GPL-2.0-or-later license:
https://github.com/Uniswap/v3-periphery*

**Inherits:** [IMulticall](IMulticall.md) [ISelfPermit](ISelfPermit.md) [IPoolInitializer](IPoolInitializer.md)

## Structs
### MigrateParams



```solidity
struct MigrateParams {
  address pair;
  uint256 liquidityToMigrate;
  uint8 percentageToMigrate;
  address token0;
  address token1;
  uint160 poolNonce;
  int24 tickLower;
  int24 tickUpper;
  uint256 amount0Min;
  uint256 amount1Min;
  address recipient;
  uint256 deadline;
  bool refundAsNative;
}
```


## Functions
### migrate

```solidity
function migrate(struct IV3Migrator.MigrateParams params) external
```
**Selector**: `0xb5b1dfde`

Migrates liquidity to Algebra by burning v2 liquidity and minting a new position for Algebra

*Developer note: &#x60;amount0Min&#x60; and &#x60;amount1Min&#x60; set lower bounds on the token amounts used to mint the new position.
Set each minimum based on the expected amount after applying &#x60;percentageToMigrate&#x60; and your slippage tolerance.
A zero minimum allows any amount of that token, including zero. If the pool price moves into the selected
range before execution, the migration may use both tokens.*

| Name | Type | Description |
| ---- | ---- | ----------- |
| params | struct IV3Migrator.MigrateParams | The params necessary to migrate v2 liquidity, encoded as `MigrateParams` in calldata |


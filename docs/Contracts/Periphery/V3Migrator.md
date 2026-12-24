

# V3Migrator


Algebra Migrator



*Developer note: Credit to Uniswap Labs under GPL-2.0-or-later license:
https://github.com/Uniswap/v3-periphery*

**Inherits:** [IV3Migrator](interfaces/IV3Migrator.md) [PeripheryImmutableState](base/PeripheryImmutableState.md) [PoolInitializer](base/PoolInitializer.md) [Multicall](base/Multicall.md) [SelfPermit](base/SelfPermit.md)

## Public variables
### nonfungiblePositionManager
```solidity
address immutable nonfungiblePositionManager
```
**Selector**: `0xb44a2722`





## Functions
### constructor

```solidity
constructor(address _factory, address _WNativeToken, address _nonfungiblePositionManager, address _poolDeployer) public
```



| Name | Type | Description |
| ---- | ---- | ----------- |
| _factory | address |  |
| _WNativeToken | address |  |
| _nonfungiblePositionManager | address |  |
| _poolDeployer | address |  |

### receive

```solidity
receive() external payable
```



### migrate

```solidity
function migrate(struct IV3Migrator.MigrateParams params) external
```
**Selector**: `0xad40d131`

Migrates liquidity to Algebra by burning v2 liquidity and minting a new position for Algebra

*Developer note: &#x60;amount0Min&#x60; and &#x60;amount1Min&#x60; set lower bounds on the token amounts used to mint the new position.
Set each minimum based on the expected amount after applying &#x60;percentageToMigrate&#x60; and your slippage tolerance.
A zero minimum allows any amount of that token, including zero. If the pool price moves into the selected
range before execution, the migration may use both tokens.*

| Name | Type | Description |
| ---- | ---- | ----------- |
| params | struct IV3Migrator.MigrateParams | The params necessary to migrate v2 liquidity, encoded as `MigrateParams` in calldata |


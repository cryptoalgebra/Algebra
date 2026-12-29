

# IPoolInitializer


Creates and initializes Algebra Pools

Provides a method for creating and initializing a pool, if necessary, for bundling with other methods that
require the pool to exist.

*Developer note: Credit to Uniswap Labs under GPL-2.0-or-later license:
https://github.com/Uniswap/v3-periphery*


## Functions
### createAndInitializePoolIfNecessary

```solidity
function createAndInitializePoolIfNecessary(address token0, address token1, uint160 poolNonce, uint160 sqrtPriceX96, bytes data) external payable returns (address pool)
```
**Selector**: `0x5a88b829`

Creates a new pool if it does not exist, then initializes if not initialized

*Developer note: Reuses an existing price if initialized. The plugin data is used only when creating a pool.*

| Name | Type | Description |
| ---- | ---- | ----------- |
| token0 | address | The contract address of token0 of the pool |
| token1 | address | The contract address of token1 of the pool |
| poolNonce | uint160 | The nonce of an existing pool or the next nonce for the pair |
| sqrtPriceX96 | uint160 | The initial square root price of the pool as a Q64.96 value |
| data | bytes | Data for plugin initialization |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address | The address of the selected pool |

### createAndInitializePool

```solidity
function createAndInitializePool(address token0, address token1, uint160 expectedNonce, uint160 sqrtPriceX96, bytes data) external payable returns (address pool)
```
**Selector**: `0xaeb20744`

Creates and initializes a fresh pool or reverts if the expected nonce is stale.

*Developer note: In a multicall, pass the same nonce to mint to target the newly created pool.*

| Name | Type | Description |
| ---- | ---- | ----------- |
| token0 | address | The first token in address order |
| token1 | address | The second token in address order |
| expectedNonce | uint160 | The expected pool count for the pair before creation |
| sqrtPriceX96 | uint160 | The initial square root price as a Q64.96 value |
| data | bytes | Data for plugin creation |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address | The address of the newly created pool |


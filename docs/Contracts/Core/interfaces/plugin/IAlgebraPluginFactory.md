

# IAlgebraPluginFactory


An interface for a contract that is capable of deploying Algebra plugins



*Developer note: Such a factory can be used for automatic plugin creation for new pools.*


## Functions
### beforeCreatePoolHook

```solidity
function beforeCreatePoolHook(address pool, address creator, uint160 poolNonce, address token0, address token1, bytes data) external returns (address plugin)
```
**Selector**: `0xb660c46f`

Deploys a plugin before the pool is created

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address | The predicted address of the new pool |
| creator | address | The caller of AlgebraFactory.createPool |
| poolNonce | uint160 | The zero-based nonce assigned by the factory for this token pair |
| token0 | address | The first token in address order |
| token1 | address | The second token in address order |
| data | bytes | Data for plugin creation |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| plugin | address | The address of the new plugin |

### afterCreatePoolHook

```solidity
function afterCreatePoolHook(address plugin, address pool, uint160 poolNonce) external
```
**Selector**: `0x58952929`

Called after the pool is created

| Name | Type | Description |
| ---- | ---- | ----------- |
| plugin | address | The plugin address |
| pool | address | The address of the new pool |
| poolNonce | uint160 | The zero-based nonce assigned by the factory for this token pair |


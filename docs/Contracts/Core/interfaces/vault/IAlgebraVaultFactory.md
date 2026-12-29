

# IAlgebraVaultFactory


The interface for the Algebra Vault Factory

This contract can be used for automatic vaults creation

*Developer note: Version: Algebra Integral*


## Functions
### getVaultForPool

```solidity
function getVaultForPool(address pool) external view returns (address communityFeeVault)
```
**Selector**: `0x7570e389`

returns address of the community fee vault for the pool

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address | the address of Algebra Integral pool |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| communityFeeVault | address | the address of community fee vault |

### createVaultForPool

```solidity
function createVaultForPool(address pool, address creator, uint160 poolNonce, address token0, address token1) external returns (address communityFeeVault)
```
**Selector**: `0x689b2efa`

Creates the community fee vault for the pool if needed

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address | The address of the new pool |
| creator | address | The caller of AlgebraFactory.createPool |
| poolNonce | uint160 | The zero-based nonce assigned by the factory for this token pair |
| token0 | address | The first token in address order |
| token1 | address | The second token in address order |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| communityFeeVault | address | The address of the community fee vault |




# IAlgebraFactory


The interface for the Algebra Factory



*Developer note: Credit to Uniswap Labs under GPL-2.0-or-later license:
https://github.com/Uniswap/v3-core/tree/main/contracts/interfaces*


## Events
### RenounceOwnershipStart

```solidity
event RenounceOwnershipStart(uint256 timestamp, uint256 finishTimestamp)
```

Emitted when a process of ownership renounce is started

| Name | Type | Description |
| ---- | ---- | ----------- |
| timestamp | uint256 | The timestamp of event |
| finishTimestamp | uint256 | The timestamp when ownership renounce will be possible to finish |

### RenounceOwnershipStop

```solidity
event RenounceOwnershipStop(uint256 timestamp)
```

Emitted when a process of ownership renounce cancelled

| Name | Type | Description |
| ---- | ---- | ----------- |
| timestamp | uint256 | The timestamp of event |

### RenounceOwnershipFinish

```solidity
event RenounceOwnershipFinish(uint256 timestamp)
```

Emitted when a process of ownership renounce finished

| Name | Type | Description |
| ---- | ---- | ----------- |
| timestamp | uint256 | The timestamp of ownership renouncement |

### Pool

```solidity
event Pool(address token0, address token1, address pool)
```

Emitted for every newly created pool

| Name | Type | Description |
| ---- | ---- | ----------- |
| token0 | address | The first token of the pool by address sort order |
| token1 | address | The second token of the pool by address sort order |
| pool | address | The address of the created pool |

### PoolWithNonce

```solidity
event PoolWithNonce(address token0, address token1, uint160 poolNonce, address pool)
```

Emitted immediately after Pool for every nonce, including zero

| Name | Type | Description |
| ---- | ---- | ----------- |
| token0 | address | The first token in address order |
| token1 | address | The second token in address order |
| poolNonce | uint160 | The zero-based nonce assigned within this pair |
| pool | address | The address of the created pool |

### DefaultCommunityFee

```solidity
event DefaultCommunityFee(uint16 newDefaultCommunityFee)
```

Emitted when the default community fee is changed

| Name | Type | Description |
| ---- | ---- | ----------- |
| newDefaultCommunityFee | uint16 | The new default community fee value |

### DefaultTickspacing

```solidity
event DefaultTickspacing(int24 newDefaultTickspacing)
```

Emitted when the default tickspacing is changed

| Name | Type | Description |
| ---- | ---- | ----------- |
| newDefaultTickspacing | int24 | The new default tickspacing value |

### DefaultFee

```solidity
event DefaultFee(uint16 newDefaultFee)
```

Emitted when the default fee is changed

| Name | Type | Description |
| ---- | ---- | ----------- |
| newDefaultFee | uint16 | The new default fee value |

### DefaultPluginFactory

```solidity
event DefaultPluginFactory(address defaultPluginFactoryAddress)
```

Emitted when the defaultPluginFactory address is changed

| Name | Type | Description |
| ---- | ---- | ----------- |
| defaultPluginFactoryAddress | address | The new defaultPluginFactory address |

### VaultFactory

```solidity
event VaultFactory(address newVaultFactory)
```

Emitted when the vaultFactory address is changed

| Name | Type | Description |
| ---- | ---- | ----------- |
| newVaultFactory | address | The new vaultFactory address |

### PendingAlgebraFeeManager

```solidity
event PendingAlgebraFeeManager(address pendingAlgebraFeeManager)
```

Emitted when the transfer of the Algebra fee manager role is started

| Name | Type | Description |
| ---- | ---- | ----------- |
| pendingAlgebraFeeManager | address | The address that can accept the role |

### AlgebraFeeManager

```solidity
event AlgebraFeeManager(address newAlgebraFeeManager)
```

Emitted when the Algebra fee manager is changed

| Name | Type | Description |
| ---- | ---- | ----------- |
| newAlgebraFeeManager | address | The new Algebra fee manager address |


## Functions
### POOLS_ADMINISTRATOR_ROLE

```solidity
function POOLS_ADMINISTRATOR_ROLE() external view returns (bytes32)
```
**Selector**: `0xb500a48b`

role that can change the settings of pools, except the community fee and the community vault

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | bytes32 | The hash corresponding to this role |

### hasRoleOrOwner

```solidity
function hasRoleOrOwner(bytes32 role, address account) external view returns (bool)
```
**Selector**: `0xe8ae2b69`

Returns &#x60;true&#x60; if &#x60;account&#x60; has been granted &#x60;role&#x60; or &#x60;account&#x60; is owner.

| Name | Type | Description |
| ---- | ---- | ----------- |
| role | bytes32 | The hash corresponding to the role |
| account | address | The address for which the role is checked |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | bool | bool Whether the address has this role or the owner role or not |

### owner

```solidity
function owner() external view returns (address)
```
**Selector**: `0x8da5cb5b`

Returns the current owner of the factory

*Developer note: Can be changed by the current owner via transferOwnership(address newOwner)*

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | address | The address of the factory owner |

### poolDeployer

```solidity
function poolDeployer() external view returns (address)
```
**Selector**: `0x3119049a`

Returns the current poolDeployerAddress

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | address | The address of the poolDeployer |

### poolExtension

```solidity
function poolExtension() external view returns (address)
```
**Selector**: `0x0d2077ca`

Returns the shared pool extension contract address

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | address | The address of the pool extension |

### defaultCommunityFee

```solidity
function defaultCommunityFee() external view returns (uint16)
```
**Selector**: `0x2f8a39dd`

Returns the default community fee

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | uint16 | Fee which will be set at the creation of the pool |

### defaultFee

```solidity
function defaultFee() external view returns (uint16)
```
**Selector**: `0x5a6c72d0`

Returns the default fee

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | uint16 | Fee which will be set at the creation of the pool |

### defaultTickspacing

```solidity
function defaultTickspacing() external view returns (int24)
```
**Selector**: `0x29bc3446`

Returns the default tickspacing

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | int24 | Tickspacing which will be set at the creation of the pool |

### defaultPluginFactory

```solidity
function defaultPluginFactory() external view returns (contract IAlgebraPluginFactory)
```
**Selector**: `0xd0ad2792`

Return the current pluginFactory address

*Developer note: This contract is used to automatically set a plugin address in new liquidity pools*

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | contract IAlgebraPluginFactory | Algebra plugin factory |

### vaultFactory

```solidity
function vaultFactory() external view returns (contract IAlgebraVaultFactory)
```
**Selector**: `0xd8a06f73`

Return the current vaultFactory address

*Developer note: This contract is used to automatically set a vault address in new liquidity pools*

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | contract IAlgebraVaultFactory | Algebra vault factory |

### algebraFeeManager

```solidity
function algebraFeeManager() external view returns (address)
```
**Selector**: `0x9d754dde`

Returns the Algebra fee manager, the only address that can change the vault factory, the vaults of pools,
the default community fee and the community fee of pools

*Developer note: Independent of the owner and the roles: it is the factory deployer initially and can be changed only by itself*

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | address | The address of the Algebra fee manager |

### pendingAlgebraFeeManager

```solidity
function pendingAlgebraFeeManager() external view returns (address)
```
**Selector**: `0xb01064ef`

Returns the address that can accept the Algebra fee manager role

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | address | The address of the pending Algebra fee manager |

### defaultConfigurationForPool

```solidity
function defaultConfigurationForPool() external view returns (uint16 communityFee, int24 tickSpacing, uint16 fee)
```
**Selector**: `0x25b355d6`

Returns the default communityFee, tickspacing and fee for pool

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| communityFee | uint16 | which will be set at the creation of the pool |
| tickSpacing | int24 | which will be set at the creation of the pool |
| fee | uint16 | which will be set at the creation of the pool |

### computePoolAddress

```solidity
function computePoolAddress(address token0, address token1) external view returns (address pool)
```
**Selector**: `0xd8ed2241`

Compatibility lookup for the predicted address at nonce zero with ordered tokens

| Name | Type | Description |
| ---- | ---- | ----------- |
| token0 | address |  |
| token1 | address |  |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address |  |

### computePoolAddressByNonce

```solidity
function computePoolAddressByNonce(address token0, address token1, uint160 poolNonce) external view returns (address pool)
```
**Selector**: `0xafe78eef`

Predicts a pool address for ordered tokens, regardless of whether the pool exists

| Name | Type | Description |
| ---- | ---- | ----------- |
| token0 | address |  |
| token1 | address |  |
| poolNonce | uint160 |  |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address |  |

### poolCount

```solidity
function poolCount(address tokenA, address tokenB) external view returns (uint160)
```
**Selector**: `0x62849aa4`

Number of pools for a pair in either order. Also the nonce of the next pool.

| Name | Type | Description |
| ---- | ---- | ----------- |
| tokenA | address |  |
| tokenB | address |  |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | uint160 |  |

### poolByNonce

```solidity
function poolByNonce(address tokenA, address tokenB, uint160 poolNonce) external view returns (address pool)
```
**Selector**: `0xb519348c`

Returns the pool at the specified nonce or zero if missing. Tokens may be in either order.

| Name | Type | Description |
| ---- | ---- | ----------- |
| tokenA | address |  |
| tokenB | address |  |
| poolNonce | uint160 |  |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address |  |

### poolByPair

```solidity
function poolByPair(address tokenA, address tokenB) external view returns (address pool)
```
**Selector**: `0xd9a641e1`

Compatibility lookup for poolByNonce(tokenA, tokenB, 0). Returns zero if the pair has no pools.

| Name | Type | Description |
| ---- | ---- | ----------- |
| tokenA | address |  |
| tokenB | address |  |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address |  |

### POOL_INIT_CODE_HASH

```solidity
function POOL_INIT_CODE_HASH() external view returns (bytes32)
```
**Selector**: `0xdc6fd8ab`

returns keccak256 of AlgebraPool init bytecode.

*Developer note: the hash value changes with any change in the pool bytecode*

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| [0] | bytes32 | Keccak256 hash of AlgebraPool contract init bytecode |

### renounceOwnershipStartTimestamp

```solidity
function renounceOwnershipStartTimestamp() external view returns (uint256 timestamp)
```
**Selector**: `0x084bfff9`



**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| timestamp | uint256 | The timestamp of the beginning of the renounceOwnership process |

### createPool

```solidity
function createPool(address tokenA, address tokenB, bytes data) external returns (address pool)
```
**Selector**: `0x321935c6`

Creates a new pool with the next sequential nonce for this token pair, starting at zero

*Developer note: tokenA and tokenB may be passed in either order: token0/token1 or token1/token0.
Read poolNonce() on the returned pool to get its assigned nonce.*

| Name | Type | Description |
| ---- | ---- | ----------- |
| tokenA | address | One of the two tokens in the desired pool |
| tokenB | address | The other of the two tokens in the desired pool |
| data | bytes | Data for plugin creation |

**Returns:**

| Name | Type | Description |
| ---- | ---- | ----------- |
| pool | address | The address of the newly created pool |

### setDefaultCommunityFee

```solidity
function setDefaultCommunityFee(uint16 newDefaultCommunityFee) external
```
**Selector**: `0x8d5a8711`



*Developer note: updates default community fee for new pools. Only the Algebra fee manager can call it*

| Name | Type | Description |
| ---- | ---- | ----------- |
| newDefaultCommunityFee | uint16 | The new community fee, _must_ be <= MAX_COMMUNITY_FEE |

### setDefaultFee

```solidity
function setDefaultFee(uint16 newDefaultFee) external
```
**Selector**: `0x77326584`



*Developer note: updates default fee for new pools*

| Name | Type | Description |
| ---- | ---- | ----------- |
| newDefaultFee | uint16 | The new fee, _must_ be <= MAX_DEFAULT_FEE |

### setDefaultTickspacing

```solidity
function setDefaultTickspacing(int24 newDefaultTickspacing) external
```
**Selector**: `0xf09489ac`



*Developer note: updates default tickspacing for new pools*

| Name | Type | Description |
| ---- | ---- | ----------- |
| newDefaultTickspacing | int24 | The new tickspacing, _must_ be <= MAX_TICK_SPACING and >= MIN_TICK_SPACING |

### setDefaultPluginFactory

```solidity
function setDefaultPluginFactory(address newDefaultPluginFactory) external
```
**Selector**: `0x2939dd97`



*Developer note: updates pluginFactory address*

| Name | Type | Description |
| ---- | ---- | ----------- |
| newDefaultPluginFactory | address | address of new plugin factory |

### setVaultFactory

```solidity
function setVaultFactory(address newVaultFactory) external
```
**Selector**: `0x3ea7fbdb`



*Developer note: updates vaultFactory address. Only the Algebra fee manager can call it*

| Name | Type | Description |
| ---- | ---- | ----------- |
| newVaultFactory | address | address of new vault factory |

### transferAlgebraFeeManagerRole

```solidity
function transferAlgebraFeeManagerRole(address newAlgebraFeeManager) external
```
**Selector**: `0x50eea0c8`

Starts the transfer of the Algebra fee manager role, the new manager has to accept it.
Only the Algebra fee manager can call it

| Name | Type | Description |
| ---- | ---- | ----------- |
| newAlgebraFeeManager | address | The address that can accept the role |

### acceptAlgebraFeeManagerRole

```solidity
function acceptAlgebraFeeManagerRole() external
```
**Selector**: `0xad6129ac`

Accepts the Algebra fee manager role. Only the pending Algebra fee manager can call it

### startRenounceOwnership

```solidity
function startRenounceOwnership() external
```
**Selector**: `0x469388c4`

Starts process of renounceOwnership. After that, a certain period
of time must pass before the ownership renounce can be completed.

### stopRenounceOwnership

```solidity
function stopRenounceOwnership() external
```
**Selector**: `0x238a1d74`

Stops process of renounceOwnership and removes timer.


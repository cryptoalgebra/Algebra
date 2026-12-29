# Pool nonces in Integral v1.3

A pool is identified within one factory by the sorted token addresses and a `uint160 poolNonce`. Each successful `createPool` call creates a new pool. For example, calls with pairs (A, B), (B, A), (A, C) and (A, B) receive nonces 0, 1, 0 and 2, respectively.

## Factory API

| Operation | Result |
| --- | --- |
| `createPool(a, b, data)` | Creates the next pool for this pair and returns its address. |
| `poolCount(a, b)` | Returns the number of pools, which is also the next nonce. |
| `poolByNonce(a, b, n)` | Returns the address at nonce `n` or the zero address if missing. |
| `poolByPair(a, b)` | Compatibility alias for `poolByNonce(a, b, 0)`. |

These functions accept either token order. Read `pool.poolNonce()` for the assigned nonce. Enumerate existing pools from zero up to but excluding `poolCount`. The factory stores the deployed address once per sorted pair and nonce. A reverted creation rolls back both the count and the address.

The factory deploys uninitialized pools. For a fresh pool and an initial position in one transaction, sort the tokens, choose `n = poolCount(a, b)` and bundle the following calls in the position manager's `multicall`.

1. Call `createAndInitializePool(token0, token1, n, sqrtPriceX96, data)`.
2. Call `mint` with the same tokens and `poolNonce = n`.

The two calls take independent arguments. Use the same nonce in both, since multicall does not pass the result of the first call into mint. The first call reverts if another transaction has already taken that nonce. Refresh the count and rebuild both calls on retry. Use `createAndInitializePoolIfNecessary` only when reusing an existing pool is acceptable. An initialized pool keeps its existing price, and creation data is only used for new pools.

## Address calculation

Sort the tokens so that `token0 < token1` before calling `computePoolAddressByNonce(token0, token1, n)`. This function predicts an address even when the pool has yet to be created. The two-argument `computePoolAddress` selects nonce zero. The CREATE2 deployer is `factory.poolDeployer()`. Use the deployment's `POOL_INIT_CODE_HASH()` as the pool bytecode changed in this version.

```solidity
bytes32 salt = keccak256(abi.encode(n, token0, token1));
```

This encoding includes the nonce even when it is zero. Clients using the old two-token salt must update their address calculation.

## Creation hooks

The plugin factory receives the predicted address in `beforeCreatePoolHook` and the deployed address in `afterCreatePoolHook`. The factory passes the assigned `uint160 poolNonce` to both hooks and to `createVaultForPool`. The creator is the direct caller of `AlgebraFactory.createPool`, which can be the position manager.

During the after hook the pool already exposes `poolNonce()`. The factory registers its address and advances the count after the hook returns. By the time the vault factory runs, both lookups reflect the new pool.

## Integration changes

- Refresh ABIs for the router, quoters, migrator and position manager. Replacing an input of type `address` with `uint160` changes the function selector, including inputs inside tuples. In `positions(tokenId)`, the NFT permit `nonce` and the pool's `poolNonce` are independent.
- Pack each hop as `tokenIn | uint160 poolNonce | tokenOut`, 20 bytes per field. Adjacent hops share the intermediate token. Reverse the hop order and token direction for exact output. The width is unchanged. Legacy custom deployer addresses have no equivalent meaning in a new path.
- Every creation emits `Pool(token0, token1, pool)` followed immediately by `PoolWithNonce(token0, token1, poolNonce, pool)`, including for nonce zero. The first event keeps the original signature. The second indexes both tokens and the nonce, with the pool address in the data. A nonce-aware indexer can subscribe to the second event alone. When consuming both, deduplicate by chain and pool address.
- All pools use the configured plugin and vault factories. Update all three creation methods to accept a uint160 as the third argument. This changes their selectors. Key plugin and vault state by pool address. The custom entry point, deployer roles and custom pool lookup API have been removed.
- Keep the previous deployment's ABI, init code hash and routing configuration for existing pools. No positions or liquidity are migrated automatically.

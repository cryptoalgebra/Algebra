# Algebra Periphery
<a href="https://github.com/cryptoalgebra/Algebra/actions/workflows/tests_periphery.yml"><img alt="Tests status" src="https://github.com/cryptoalgebra/Algebra/actions/workflows/tests_periphery.yml/badge.svg"></a>
<a href="https://github.com/cryptoalgebra/Algebra/actions/workflows/echidna_periphery.yml"><img alt="Echidna status" src="https://github.com/cryptoalgebra/Algebra/actions/workflows/echidna_periphery.yml/badge.svg"></a>

[![npm](https://img.shields.io/npm/v/@cryptoalgebra/integral-periphery?style=flat)](https://www.npmjs.com/package/@cryptoalgebra/integral-periphery)

This directory contains the periphery smart contracts for the Algebra DEX. For the lower level core contracts, see the `core` directory.

## Minting from prefunded token balances

`NonfungiblePositionManager.mintFromBalances` uses the full ERC-20 balances of the two pool tokens.
It sends the NFT to `recipient` and leaves unused tokens on the manager for subsequent calls.
The caller needs no allowance to the manager.
Wrap native currency first. The method rejects native value and sizes the position from ERC-20 balances.
If the manager already holds enough native currency to cover the wrapped token payment, `pay` wraps
that amount and leaves the prefunded wrapped tokens for the sweep. Otherwise it spends the wrapped tokens.
Keep unrelated native funds out of the manager during this batch.

**Use a single atomic transaction.** The manager has no per-user accounting for prefunded tokens.
Anyone can spend or sweep a balance left there. Use standard tokens without transfer hooks and
trusted plugins. The manager guards the mint and each sweep separately.

For a new pool with Bundler3 and GeneralAdapter1, build the calls in this order.

1. Finish all swaps with the adapter as recipient. Check each swap's minimum output independently.
2. Call `createAndInitializePool` with the expected pair-local nonce. Use that same `poolNonce` for the mint.
3. Use the adapter's `erc20Transfer(token, manager, type(uint256).max)` for each funded side.
4. Immediately call `mintFromBalances` with the sorted token addresses, pool nonce, tick range,
   `amount0Min`, `amount1Min`, `minLiquidity`, final recipient and deadline.
5. Call `sweepToken(token0, 0, recipient)` and `sweepToken(token1, 0, recipient)` on the manager.
   To return native currency, replace the wrapped token's sweep with `unwrapWNativeToken(0, recipient)`.
   Set `skipRevert = false` for every step, including both refunds.

The amount minima apply to tokens deposited into the position. A side outside the range can require zero.
Set a nonzero floor for the actual liquidity received using the intended price, range and swap minima.

## Slither

*Works correctly starting from the version 0.9.0*

## License

Smart contracts of the periphery are based on [UniswapV3 periphery](https://github.com/Uniswap/v3-periphery) and retain the GPL-2.0 or later license.

Contracts have been changed in some places to be compatible with the Algebra Core and use its unique functionality.

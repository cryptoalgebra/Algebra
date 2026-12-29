import { loadFixture, setBalance } from '@nomicfoundation/hardhat-network-helpers';
import { ZeroAddress } from 'ethers';
import { ethers } from 'hardhat';
import completeFixture from './shared/completeFixture';
import { MaxUint128 } from './shared/constants';
import { encodePriceSqrt } from './shared/encodePriceSqrt';
import { expect } from './shared/expect';

describe('NonfungiblePositionManager.mintFromBalances', () => {
  async function fixture() {
    const [caller, recipient] = await ethers.getSigners();
    const { factory, nft, tokens, wnative } = await completeFixture();
    const [a, b] = tokens;
    const token0 = await a.getAddress();
    const token1 = await b.getAddress();
    await nft.createAndInitializePool(token0, token1, 0, encodePriceSqrt(1, 1), '0x');
    const pool = await factory.poolByNonce(token0, token1, 0);
    const params = {
      token0,
      token1,
      poolNonce: 0,
      tickLower: -600,
      tickUpper: 600,
      amount0Min: 0,
      amount1Min: 0,
      minLiquidity: 1,
      recipient: recipient.address,
      deadline: 1,
    };
    return { caller, recipient, nft, factory, a, b, wnative, pool, params };
  }

  it('leaves unspent tokens on the manager until explicitly swept', async () => {
    const { caller, recipient, nft, a, b, pool, params } = await loadFixture(fixture);
    await a.transfer(nft, 1500);
    await b.transfer(nft, 1000);
    const before = await Promise.all([a.balanceOf(caller), b.balanceOf(caller)]);
    const { tokenId, liquidity, amount0, amount1 } = await nft.mintFromBalances.staticCall(params);
    expect([amount0, amount1]).to.deep.equal([1000n, 1000n]);
    await expect(nft.mintFromBalances({ ...params, amount0Min: amount0, amount1Min: amount1, minLiquidity: liquidity }))
      .to.emit(nft, 'IncreaseLiquidity')
      .withArgs(tokenId, liquidity, liquidity, amount0, amount1, pool);
    expect(await nft.ownerOf(tokenId)).to.eq(recipient.address);
    expect((await nft.positions(tokenId)).liquidity).to.eq(liquidity);
    expect(await a.balanceOf(nft)).to.eq(500);
    expect(await a.balanceOf(recipient)).to.eq(0);
    expect(await b.balanceOf(recipient)).to.eq(0);
    for (const token of [a, b]) {
      expect(await token.balanceOf(pool)).to.eq(1000);
      expect(await token.allowance(caller, nft)).to.eq(0);
    }
    expect(await Promise.all([a.balanceOf(caller), b.balanceOf(caller)])).to.deep.equal(before);
  });

  it('sweeps both sides atomically and rolls back the mint if the second sweep fails', async () => {
    const { nft, a, b, pool, recipient, params } = await loadFixture(fixture);
    await a.transfer(nft, 1500);
    await b.transfer(nft, 1000);
    const batch = (minimum1: number) => [
      nft.interface.encodeFunctionData('mintFromBalances', [params]),
      nft.interface.encodeFunctionData('sweepToken', [params.token0, 500, recipient.address]),
      nft.interface.encodeFunctionData('sweepToken', [params.token1, minimum1, recipient.address]),
    ];
    await expect(nft.multicall(batch(1))).to.be.revertedWith('Insufficient token');
    expect(await nft.balanceOf(recipient)).to.eq(0);
    expect(await a.balanceOf(recipient)).to.eq(0);
    expect(await a.balanceOf(nft)).to.eq(1500);
    expect(await b.balanceOf(nft)).to.eq(1000);
    expect(await a.balanceOf(pool)).to.eq(0);
    expect(await b.balanceOf(pool)).to.eq(0);

    await nft.multicall(batch(0));
    expect(await nft.ownerOf(1)).to.eq(recipient.address);
    expect(await a.balanceOf(recipient)).to.eq(500);
    expect(await a.balanceOf(nft)).to.eq(0);
    expect(await b.balanceOf(nft)).to.eq(0);
  });

  it('supports one-sided ranges and lets the caller sweep the unused token', async () => {
    const { nft, a, b, recipient, params } = await loadFixture(fixture);
    await a.transfer(nft, 1000);
    const above = { ...params, tickLower: 60, amount0Min: 1000 };
    await nft.mintFromBalances(above);
    expect(await a.balanceOf(nft)).to.eq(0);
    await a.transfer(nft, 91);
    await b.transfer(nft, 1000);
    await nft.multicall([
      nft.interface.encodeFunctionData('mintFromBalances', [{ ...params, tickUpper: -60, amount1Min: 1000 }]),
      nft.interface.encodeFunctionData('sweepToken', [params.token0, 91, recipient.address]),
    ]);
    expect(await a.balanceOf(recipient)).to.eq(91);
    expect(await b.balanceOf(nft)).to.eq(0);
    expect(await nft.balanceOf(recipient)).to.eq(2);
  });

  async function wrappedFixture() {
    const { nft, a, wnative, params, factory, recipient } = await fixture();
    const [token0, token1] = [params.token0, await wnative.getAddress()].sort((x, y) =>
      x.toLowerCase().localeCompare(y.toLowerCase()),
    );
    await nft.createAndInitializePool(token0, token1, 0, encodePriceSqrt(1, 1), '0x');
    await wnative.deposit({ value: 1200 });
    await wnative.transfer(nft, 1200);
    await a.transfer(nft, 1000);
    const mint = nft.interface.encodeFunctionData('mintFromBalances', [{ ...params, token0, token1 }]);
    return { nft, wnative, recipient, mint, pool: await factory.poolByNonce(token0, token1, 0) };
  }

  it('pays with wrapped tokens when native funds fall short and unwraps only the remainder', async () => {
    const { nft, wnative, recipient, mint, pool } = await loadFixture(wrappedFixture);
    await setBalance(await nft.getAddress(), 999n);
    const batch = [mint, nft.interface.encodeFunctionData('unwrapWNativeToken', [200, recipient.address])];
    await expect(nft.multicall(batch)).to.changeEtherBalance(recipient, 200);
    expect(await wnative.balanceOf(pool)).to.eq(1000);
    expect(await wnative.balanceOf(recipient)).to.eq(0);
    expect(await wnative.balanceOf(nft)).to.eq(0);
    expect(await ethers.provider.getBalance(nft)).to.eq(999);
  });

  it('uses native funds when they cover the payment and sweeps the full wrapped balance', async () => {
    const { nft, wnative, recipient, mint, pool } = await loadFixture(wrappedFixture);
    await setBalance(await nft.getAddress(), 1000n);
    const sweep = nft.interface.encodeFunctionData('sweepToken', [await wnative.getAddress(), 1200, recipient.address]);
    await nft.multicall([mint, sweep]);
    expect(await wnative.balanceOf(pool)).to.eq(1000);
    expect(await wnative.balanceOf(recipient)).to.eq(1200);
    expect(await wnative.balanceOf(nft)).to.eq(0);
    expect(await ethers.provider.getBalance(nft)).to.eq(0);
  });

  it('checks deadline, recipient and nonzero liquidity floor', async () => {
    const { nft, params } = await loadFixture(fixture);
    for (const recipient of [ZeroAddress, await nft.getAddress()]) {
      await expect(nft.mintFromBalances({ ...params, recipient })).to.be.revertedWith('Invalid recipient');
    }
    await expect(nft.mintFromBalances({ ...params, minLiquidity: 0 })).to.be.revertedWith('Zero minimum liquidity');
    await nft.setTime(2);
    await expect(nft.mintFromBalances(params)).to.be.revertedWith('Transaction too old');
  });

  it('never draws on existing approvals or accepts native value', async () => {
    const { nft, a, b, caller, params } = await loadFixture(fixture);
    await a.approve(nft, 1000);
    await b.approve(nft, 1000);
    await a.transfer(nft, 1000);
    await expect(nft.mintFromBalances(params)).to.be.reverted;
    await b.transfer(nft, 500);
    const data = nft.interface.encodeFunctionData('mintFromBalances', [params]);
    await expect(caller.sendTransaction({ to: nft, data, value: 1 })).to.be.reverted;
    await nft.mintFromBalances(params);
    expect(await a.allowance(caller, nft)).to.eq(1000);
    expect(await b.allowance(caller, nft)).to.eq(1000);
  });

  it('checks both deposited amounts and the actual liquidity reported by the pool', async () => {
    const { nft, a, b, params, pool, recipient } = await loadFixture(fixture);
    await a.transfer(nft, 10000);
    await b.transfer(nft, 10000);
    const { liquidity } = await nft.mintFromBalances.staticCall(params);
    for (const field of ['amount0Min', 'amount1Min']) {
      await expect(nft.mintFromBalances({ ...params, [field]: 10001 })).to.be.revertedWith('Price slippage check');
    }
    // The test token reduces the pool receipt after desired liquidity has been computed.
    await a.setFee(100);
    await expect(nft.mintFromBalances({ ...params, minLiquidity: liquidity })).to.be.revertedWith(
      'Insufficient liquidity',
    );
    expect(await nft.balanceOf(recipient)).to.eq(0);
    for (const token of [a, b]) {
      expect(await token.balanceOf(nft)).to.eq(10000);
      expect(await token.balanceOf(pool)).to.eq(0);
    }
  });

  it('atomically creates a second pool, collects into the manager and remints, with rollback on slippage', async () => {
    const { caller, recipient, nft, a, b, factory, params } = await loadFixture(fixture);
    await a.approve(nft, 10000);
    await b.approve(nft, 10000);
    await nft.mint({ ...params, recipient: caller.address, amount0Desired: 10000, amount1Desired: 10000 });
    const { liquidity } = await nft.positions(1);
    const batch = (minLiquidity: bigint) => [
      nft.interface.encodeFunctionData('createAndInitializePool', [
        params.token0,
        params.token1,
        1,
        encodePriceSqrt(1, 1),
        '0x',
      ]),
      nft.interface.encodeFunctionData('decreaseLiquidity', [
        { tokenId: 1, liquidity, amount0Min: 0, amount1Min: 0, deadline: 1 },
      ]),
      nft.interface.encodeFunctionData('collect', [
        { tokenId: 1, recipient: ZeroAddress, amount0Max: MaxUint128, amount1Max: MaxUint128 },
      ]),
      nft.interface.encodeFunctionData('mintFromBalances', [{ ...params, poolNonce: 1, minLiquidity }]),
      nft.interface.encodeFunctionData('sweepToken', [params.token0, 0, recipient.address]),
      nft.interface.encodeFunctionData('sweepToken', [params.token1, 0, recipient.address]),
    ];
    await expect(nft.multicall(batch(MaxUint128))).to.be.revertedWith('Insufficient liquidity');
    expect(await factory.poolCount(a, b)).to.eq(1);
    expect((await nft.positions(1)).liquidity).to.eq(liquidity);
    await nft.multicall(batch(1n));
    expect(await nft.ownerOf(2)).to.eq(recipient.address);
    expect((await nft.positions(2)).poolNonce).to.eq(1);
    expect((await nft.positions(1)).liquidity).to.eq(0);
    await expect(nft.multicall(batch(1n))).to.be.revertedWith('Unexpected pool nonce');
  });
});

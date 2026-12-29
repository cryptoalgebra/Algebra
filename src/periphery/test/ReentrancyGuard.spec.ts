import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { MaxUint256, Wallet, ZeroAddress, ZeroHash } from 'ethers';
import { ethers } from 'hardhat';
import { PositionGuardTest__factory } from '../typechain';
import { encodePath } from './shared/path';
import { getPermitSignature } from './shared/permit';
import { createPool } from './shared/quoter';
import { migrationFixture } from './shared/migrationFixture';
import completeFixture from './shared/completeFixture';
import { MaxUint128 } from './shared/constants';
import { encodePriceSqrt } from './shared/encodePriceSqrt';
import { expect } from './shared/expect';

describe('NFPM position guard', () => {
  async function fixture() {
    const [owner] = await ethers.getSigners();
    const { factory, wnative, nftDescriptor, tokens } = await completeFixture();
    const manager = await new PositionGuardTest__factory(owner).deploy(
      factory,
      wnative,
      nftDescriptor,
      await factory.poolDeployer(),
    );
    const token = await ethers.deployContract('GuardToken');
    const plugin = await ethers.deployContract('GuardObserver', [manager]);
    const [token0, token1] = [await tokens[0].getAddress(), await token.getAddress()].sort((a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase()),
    );
    await manager.createAndInitializePoolIfNecessary(token0, token1, 0, encodePriceSqrt(1, 1), '0x');
    const pool = await ethers.getContractAt('IAlgebraPool', await factory.poolByPair(token0, token1));
    await pool.setPlugin(plugin);
    await pool.setPluginConfig(1 << 2); // BEFORE_POSITION_MODIFY_FLAG
    await token.approve(manager, MaxUint256);
    await tokens[0].approve(manager, MaxUint256);
    const amounts = { amount0Desired: 100, amount1Desired: 100, amount0Min: 0, amount1Min: 0, deadline: 1 };
    const mint = {
      ...amounts,
      token0,
      token1,
      poolNonce: 0,
      tickLower: -600,
      tickUpper: 600,
      recipient: owner.address,
    };
    const abi = manager.interface;
    const calls = {
      createAndInitializePool: abi.encodeFunctionData('createAndInitializePool', [token0, token1, 1, encodePriceSqrt(1, 1), '0x']),
      createAndInitializePoolIfNecessary: abi.encodeFunctionData('createAndInitializePoolIfNecessary', [
        token0,
        token1,
        0,
        encodePriceSqrt(1, 1),
        '0x',
      ]),
      mint: abi.encodeFunctionData('mint', [mint]),
      increaseLiquidity: abi.encodeFunctionData('increaseLiquidity', [{ ...amounts, tokenId: 1 }]),
      decreaseLiquidity: abi.encodeFunctionData('decreaseLiquidity', [{ ...amounts, tokenId: 1, liquidity: 1 }]),
      collect: abi.encodeFunctionData('collect', [
        { tokenId: 1, recipient: owner.address, amount0Max: 1, amount1Max: 1 },
      ]),
      burn: abi.encodeFunctionData('burn', [1]),
    };
    const [asset0, asset1] = token0 === (await token.getAddress()) ? [token, tokens[0]] : [tokens[0], token];
    return { manager, plugin, token, pool, calls, mint, owner, asset0, asset1, factory, tokens };
  }

  async function sharedRange() {
    const setup = await fixture();
    const { manager, pool, mint, owner } = setup;
    const [, secondOwner] = await ethers.getSigners();
    await manager.mint(mint);
    await manager.mint({ ...mint, recipient: secondOwner.address });
    await pool.setPluginConfig(1 << 3); // AFTER_POSITION_MODIFY_FLAG
    const initial = (await manager.positions(1)).liquidity;
    expect((await manager.positions(2)).liquidity).to.equal(initial);
    const withdrawal = { tokenId: 1, liquidity: initial / 2n, amount0Min: 0, amount1Min: 0, deadline: 1 };
    const claim = { tokenId: 1, recipient: owner.address, amount0Max: MaxUint128, amount1Max: MaxUint128 };
    return { ...setup, secondOwner, initial, withdrawal, claim };
  }

  it('passes empty hook data for withdrawals and fee updates', async () => {
    const { manager, plugin, pool, withdrawal, claim } = await loadFixture(sharedRange);
    await pool.setPluginConfig((1 << 2) | (1 << 3));
    for (const [action, delta] of [
      [() => manager.decreaseLiquidity(withdrawal), -withdrawal.liquidity],
      [() => manager.collect(claim), 0n],
    ] as const) {
      await expect(action())
        .to.emit(plugin, 'BurnData')
        .withArgs(plugin.beforeModifyPosition.fragment.selector, delta, '0x')
        .and.to.emit(plugin, 'BurnData')
        .withArgs(plugin.afterModifyPosition.fragment.selector, delta, '0x');
    }
  });

  it('uses the correct fee checkpoint for each owner across a guarded liquidity change', async () => {
    const { manager, plugin, pool, asset0, secondOwner, initial, withdrawal, claim } = await loadFixture(sharedRange);
    // Distribute exactly one unit per active liquidity unit in each period, without moving the price.
    await asset0.transfer(pool, 2n * initial);
    const principal = await manager.decreaseLiquidity.staticCall(withdrawal);
    await expect(manager.decreaseLiquidity(withdrawal))
      .to.emit(plugin, 'PositionGuardState')
      .withArgs(-withdrawal.liquidity, true);
    expect((await manager.positions(1)).tokensOwed0).to.equal(principal.amount0 + initial);

    const remaining = initial - withdrawal.liquidity;
    await asset0.transfer(pool, initial + remaining);
    await expect(manager.connect(secondOwner).collect({ ...claim, tokenId: 2, recipient: secondOwner.address }))
      .to.emit(asset0, 'Transfer')
      .withArgs(await pool.getAddress(), secondOwner.address, 2n * initial);
    await expect(manager.collect(claim))
      .to.emit(asset0, 'Transfer')
      .withArgs(await pool.getAddress(), claim.recipient, principal.amount0 + initial + remaining);
  });

  it('keeps pool liquidity equal to both NFT balances through a top-up and a full exit', async () => {
    const { manager, plugin, pool, initial, withdrawal, calls, claim } = await loadFixture(sharedRange);
    await manager.decreaseLiquidity(withdrawal);
    expect((await manager.positions(1)).liquidity).to.equal(initial - withdrawal.liquidity);
    expect(await pool.liquidity()).to.equal(2n * initial - withdrawal.liquidity);

    await expect(manager.multicall([calls.increaseLiquidity]))
      .to.emit(plugin, 'PositionGuardState')
      .withArgs(initial, true);
    const updated = 2n * initial - withdrawal.liquidity;
    expect((await manager.positions(1)).liquidity).to.equal(updated);
    expect(await pool.liquidity()).to.equal(initial + updated);
    await manager.decreaseLiquidity({ ...withdrawal, liquidity: updated });
    await manager.collect(claim);
    await manager.burn(1);
    expect((await manager.positions(2)).liquidity).to.equal(initial);
    expect(await pool.liquidity()).to.equal(initial);
  });

  it('preserves both unpaid amounts across a partial collect and another withdrawal', async () => {
    const { manager, plugin, asset0, asset1, withdrawal, claim } = await loadFixture(sharedRange);
    const first = await manager.decreaseLiquidity.staticCall(withdrawal);
    await manager.decreaseLiquidity(withdrawal);
    const balances = async () => Promise.all([asset0.balanceOf(claim.recipient), asset1.balanceOf(claim.recipient)]);
    const [before0, before1] = await balances();
    await expect(manager.collect({ ...claim, amount0Max: 1, amount1Max: 2 }))
      .to.emit(plugin, 'PositionGuardState')
      .withArgs(0, true);
    const partial = await manager.positions(1);
    expect(partial.tokensOwed0).to.equal(first.amount0 - 1n);
    expect(partial.tokensOwed1).to.equal(first.amount1 - 2n);

    const second = await manager.decreaseLiquidity.staticCall(withdrawal);
    await manager.decreaseLiquidity(withdrawal);
    await manager.collect(claim);
    expect(await balances()).to.deep.equal([
      before0 + first.amount0 + second.amount0,
      before1 + first.amount1 + second.amount1,
    ]);
    const settled = await manager.positions(1);
    expect(settled.tokensOwed0).to.equal(0n);
    expect(settled.tokensOwed1).to.equal(0n);
  });

  it('holds the guard during pool initialization and releases it before the next batch step', async () => {
    const { manager, factory, tokens } = await loadFixture(fixture);
    const token0 = await tokens[1].getAddress();
    const token1 = await tokens[2].getAddress();
    await factory.createPool(token0, token1, '0x');
    const pool = await ethers.getContractAt('IAlgebraPool', await factory.poolByPair(token0, token1));
    const observer = await ethers.deployContract('GuardObserver', [manager]);
    await pool.setPlugin(observer);
    const initialize = manager.interface.encodeFunctionData('createAndInitializePoolIfNecessary', [
      token0,
      token1,
      0,
      encodePriceSqrt(1, 1),
      '0x',
    ]);
    const refund = manager.interface.encodeFunctionData('refundNativeToken');
    await expect(manager.multicall([initialize, refund], { value: 100n }))
      .to.emit(observer, 'GuardState')
      .withArgs(observer.beforeInitialize.fragment.selector, true);
    expect(await ethers.provider.getBalance(manager)).to.equal(0n);
  });

  it('holds the guard during the position hook and token payment, then releases it within the batch', async () => {
    const { manager, plugin, token, calls } = await loadFixture(fixture);
    const batch = [calls.mint, manager.interface.encodeFunctionData('guardEntered')];
    const [, result] = await manager.multicall.staticCall(batch);
    expect(manager.interface.decodeFunctionResult('guardEntered', result)[0]).to.equal(false);
    await expect(manager.multicall(batch))
      .to.emit(plugin, 'GuardState')
      .withArgs(plugin.beforeModifyPosition.fragment.selector, true)
      .and.to.emit(token, 'PaymentGuardState')
      .withArgs(true);
  });

  it('guards a prefunded mint through both position hooks and releases the lock for the next call', async () => {
    const { manager, plugin, pool, asset0, asset1, mint } = await loadFixture(fixture);
    await pool.setPluginConfig((1 << 2) | (1 << 3));
    await asset0.transfer(manager, 150);
    await asset1.transfer(manager, 100);
    const params = { ...mint, minLiquidity: 1 };
    const { liquidity } = await manager.mintFromBalances.staticCall(params);
    const batch = [
      manager.interface.encodeFunctionData('mintFromBalances', [params]),
      manager.interface.encodeFunctionData('sweepToken', [mint.token0, 0, mint.recipient]),
    ];
    await expect(manager.multicall(batch))
      .to.emit(plugin, 'GuardState')
      .withArgs(plugin.beforeModifyPosition.fragment.selector, true)
      .and.to.emit(plugin, 'PositionGuardState')
      .withArgs(liquidity, true);
    expect(await asset0.balanceOf(manager)).to.eq(0);
    expect(await asset1.balanceOf(manager)).to.eq(0);
  });

  it('keeps the guard active through afterModifyPosition on both liquidity changes', async () => {
    const { manager, plugin, pool, calls } = await loadFixture(fixture);
    await manager.multicall([calls.mint]);
    await pool.setPluginConfig(1 << 3); // AFTER_POSITION_MODIFY_FLAG
    const initial = (await manager.positions(1)).liquidity;
    await expect(manager.multicall([calls.increaseLiquidity, calls.decreaseLiquidity]))
      .to.emit(plugin, 'PositionGuardState')
      .withArgs(initial, true)
      .and.to.emit(plugin, 'PositionGuardState')
      .withArgs(-1n, true);
  });

  for (const method of [
    'createAndInitializePool',
    'createAndInitializePoolIfNecessary',
    'mint',
    'increaseLiquidity',
    'decreaseLiquidity',
    'collect',
    'burn',
  ] as const) {
    it(`rejects ${method} while the position guard is held`, async () => {
      const { manager, calls } = await loadFixture(fixture);
      await expect(manager.guardedMulticall([calls[method]])).to.be.revertedWithCustomError(
        manager,
        'ReentrancyGuardReentrantCall',
      );
    });
  }
});

describe('SwapRouter operation guard', () => {
  async function fixture() {
    return ethers.deployContract('RouterGuardTest', [ZeroAddress, ZeroAddress, ZeroAddress]);
  }

  // The guard must run before the operation attempts to use the supplied addresses.
  const single = [ZeroAddress, ZeroAddress, 0, ZeroAddress, MaxUint256, 1, 1, 0];
  const multi = ['0x', ZeroAddress, MaxUint256, 1, 1];
  const calls = {
    exactInputSingle: [single],
    exactInputSingleSupportingFeeOnTransferTokens: [single],
    exactInput: [multi],
    exactOutputSingle: [single],
    exactOutput: [multi],
    refundNativeToken: [],
    unwrapWNativeToken: [0, ZeroAddress],
    unwrapWNativeTokenWithFee: [0, ZeroAddress, 1, ZeroAddress],
    sweepToken: [ZeroAddress, 0, ZeroAddress],
    sweepTokenWithFee: [ZeroAddress, 0, ZeroAddress, 1, ZeroAddress],
    selfPermit: [ZeroAddress, 1, MaxUint256, 27, ZeroHash, ZeroHash],
    selfPermitAllowed: [ZeroAddress, 0, MaxUint256, 27, ZeroHash, ZeroHash],
  };

  for (const [method, args] of Object.entries(calls)) {
    it(`rejects ${method} while the shared guard is held`, async () => {
      const router = await loadFixture(fixture);
      const call = router.interface.encodeFunctionData(method, args);
      await expect(router.guardedMulticall([call])).to.be.revertedWithCustomError(
        router,
        'ReentrancyGuardReentrantCall',
      );
    });
  }
  describe('operation guard lifecycle', () => {
    async function observedRouter() {
      const [wallet, trader] = (await ethers.getSigners()) as unknown as Wallet[];
      const { factory, wnative, tokens, nft } = await completeFixture();
      const addresses = await Promise.all(tokens.map((token) => token.getAddress()));
      for (const token of tokens) await token.approve(nft, MaxUint256);
      await createPool(nft, wallet, addresses[0], addresses[1], 0n);
      const guarded = await ethers.deployContract('RouterGuardTest', [factory, wnative, await factory.poolDeployer()]);
      const observePool = async (tokenIn: string, tokenOut: string) => {
        const observer = await ethers.deployContract('GuardObserver', [guarded]);
        const pool = await ethers.getContractAt('IAlgebraPool', await factory.poolByPair(tokenIn, tokenOut));
        await pool.setPlugin(observer);
        await pool.setPluginConfig(3); // BEFORE_SWAP_FLAG | AFTER_SWAP_FLAG
        return observer;
      };
      const first = await observePool(addresses[0], addresses[1]);
      return { guarded, first, observePool, tokens, addresses, wallet, trader, nft, wnative };
    }

    it('holds the guard through both callbacks of a two-pool exact output swap', async () => {
      const { guarded, first, observePool, tokens, addresses, nft, wallet } = await loadFixture(observedRouter);
      await createPool(nft, wallet, addresses[1], addresses[2], 0n);
      const second = await observePool(addresses[1], addresses[2]);
      await tokens[0].approve(guarded, 5);
      const before = await tokens[2].balanceOf(wallet.address);
      const tx = await guarded.exactOutput({
        path: encodePath([addresses[2], 0n, addresses[1], 0n, addresses[0]]),
        recipient: wallet.address,
        deadline: MaxUint256,
        amountOut: 1,
        amountInMaximum: 5,
      });
      for (const observer of [first, second]) {
        await expect(tx)
          .to.emit(observer, 'GuardState')
          .withArgs(observer.beforeSwap.fragment.selector, true)
          .and.to.emit(observer, 'GuardState')
          .withArgs(observer.afterSwap.fragment.selector, true);
      }
      expect(await tokens[2].balanceOf(wallet.address)).to.equal(before + 1n);
      expect(await tokens[1].balanceOf(guarded)).to.equal(0n);
    });

    it('executes permit, swap and sweep sequentially without leaving a balance', async () => {
      const { guarded, first, tokens, addresses, wallet, trader } = await loadFixture(observedRouter);
      const address = await guarded.getAddress();
      const { v, r, s } = await getPermitSignature(wallet, tokens[0], address, 100);
      const permit = guarded.interface.encodeFunctionData('selfPermitIfNecessary', [
        addresses[0],
        100,
        MaxUint256,
        v,
        r,
        s,
      ]);
      const swap = guarded.interface.encodeFunctionData('exactInputSingle', [
        {
          tokenIn: addresses[0],
          tokenOut: addresses[1],
          poolNonce: 0,
          recipient: address,
          deadline: MaxUint256,
          amountIn: 100,
          amountOutMinimum: 1,
          limitSqrtPrice: 0,
        },
      ]);
      const sweep = guarded.interface.encodeFunctionData('sweepToken', [addresses[1], 1, trader.address]);
      const before = await tokens[1].balanceOf(trader.address);
      await expect(guarded.multicall([permit, swap, sweep]))
        .to.emit(first, 'GuardState')
        .withArgs(first.afterSwap.fragment.selector, true);
      expect(await tokens[0].allowance(wallet.address, address)).to.equal(0n);
      expect(await tokens[1].balanceOf(trader.address)).to.be.gt(before);
      expect(await tokens[1].balanceOf(address)).to.equal(0n);
    });

    it('allows a retry in the same transaction after a failed unwrap', async () => {
      const { guarded, wnative, trader } = await loadFixture(observedRouter);
      await wnative.deposit({ value: 100 });
      await wnative.transfer(guarded, 100);
      const before = await ethers.provider.getBalance(trader.address);
      await guarded.retryUnwrap(trader.address, 101, 100);
      expect(await ethers.provider.getBalance(trader.address)).to.equal(before + 100n);
      expect(await wnative.balanceOf(guarded)).to.equal(0n);
      expect(await ethers.provider.getBalance(guarded)).to.equal(0n);
    });

    it('keeps the guard active while sending unwrapped native tokens and releases it before refund', async () => {
      const { guarded, first, wnative } = await loadFixture(observedRouter);
      await wnative.deposit({ value: 100 });
      await wnative.transfer(guarded, 100);
      const unwrap = guarded.interface.encodeFunctionData('unwrapWNativeToken', [100, await first.getAddress()]);
      const refund = guarded.interface.encodeFunctionData('refundNativeToken');
      await expect(guarded.multicall([unwrap, refund], { value: 7 }))
        .to.emit(first, 'GuardState')
        .withArgs('0x00000000', true);
      expect(await ethers.provider.getBalance(first)).to.equal(100n);
      expect(await ethers.provider.getBalance(guarded)).to.equal(0n);
      expect(await wnative.balanceOf(guarded)).to.equal(0n);
    });
  });
});

describe('V3Migrator operation guard', () => {
  async function guardedMigration() {
    const setup = await migrationFixture();
    const { factoryV3, wnative, nft } = setup;
    const guarded = await ethers.deployContract('MigratorGuardTest', [
      factoryV3,
      wnative,
      nft,
      await factoryV3.poolDeployer(),
    ]);
    return { ...setup, guarded };
  }

  it('rejects both initialization and migration while the shared guard is held', async () => {
    const { guarded, migrationCalls } = await loadFixture(guardedMigration);
    for (const call of await migrationCalls()) {
      await expect(guarded.guardedMulticall([call])).to.be.revertedWithCustomError(
        guarded,
        'ReentrancyGuardReentrantCall',
      );
    }
  });

  it('holds the migrator guard during initialization and the subsequent NFPM mint', async () => {
    const {
      guarded,
      migrationCalls,
      migrationParams,
      factoryV3,
      pair,
      expectedLiquidity,
      wallet,
      nft,
      token,
      wnative,
    } = await loadFixture(guardedMigration);
    const observer = await ethers.deployContract('GuardObserver', [guarded]);
    const { token0, token1 } = await migrationParams();
    await factoryV3.createPool(token0, token1, '0x');
    const pool = await ethers.getContractAt('IAlgebraPool', await factoryV3.poolByPair(token0, token1));
    await pool.setPlugin(observer);
    await pool.setPluginConfig(1 << 2); // BEFORE_POSITION_MODIFY_FLAG
    await pair.approve(guarded, expectedLiquidity);
    await expect(guarded.multicall(await migrationCalls()))
      .to.emit(observer, 'GuardState')
      .withArgs(observer.beforeInitialize.fragment.selector, true)
      .and.to.emit(observer, 'GuardState')
      .withArgs(observer.beforeModifyPosition.fragment.selector, true);
    expect(await nft.ownerOf(1)).to.equal(wallet.address);
    expect(await token.balanceOf(guarded)).to.equal(0n);
    expect(await wnative.balanceOf(guarded)).to.equal(0n);
  });
});

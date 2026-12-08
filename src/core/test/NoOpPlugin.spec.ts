import { ethers } from 'hardhat';
import { MaxUint256 } from 'ethers';
import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from './shared/expect';
import { poolFixture } from './shared/fixtures';
import { encodePriceSqrt, expandTo18Decimals, MIN_SQRT_RATIO, MAX_SQRT_RATIO } from './shared/utilities';
import { AlgebraPool, NoOpPlugin, NoOpPluginFactory, TestERC20 } from '../typechain';

const SHARE = 1_000_000n;
const SWAP_FEE = 3000n;
const DELTA_SHARE = 1000n; // 0.1%

const AFTER_CROSS = 1 << 8;
const AMOUNT_DELTAS = 1 << 10;
// every hook and feature
const ALL_FLAGS = (1 << 11) - 1;

describe('NoOpPlugin', () => {
  async function fixture() {
    const [wallet, other] = await ethers.getSigners();
    const { factory, token0, token1, token2, swapTargetCallee: callee } = await poolFixture();

    const pluginFactoryFactory = await ethers.getContractFactory('NoOpPluginFactory');
    const deployPluginFactory = async (config: number) =>
      (await pluginFactoryFactory.deploy(
        factory,
        other.address,
        config,
        SWAP_FEE,
        DELTA_SHARE,
      )) as any as NoOpPluginFactory;

    for (const token of [token0, token1, token2]) await token.approve(callee, MaxUint256);

    // two ranges, so that swaps cross initialized ticks
    const createPool = async (pluginFactory: NoOpPluginFactory, tokenA: TestERC20, tokenB: TestERC20) => {
      await factory.setDefaultPluginFactory(pluginFactory);
      await factory.createPool(tokenA, tokenB, '0x');
      const pool = (await ethers.getContractAt(
        'AlgebraPool',
        await factory.poolByPair(tokenA, tokenB),
      )) as any as AlgebraPool;
      const plugin = (await ethers.getContractAt('NoOpPlugin', await pool.plugin())) as any as NoOpPlugin;
      await pool.initialize(encodePriceSqrt(1, 1));
      await callee.mint(pool, wallet.address, -1200, 1200, expandTo18Decimals(1));
      await callee.mint(pool, wallet.address, -120, 120, expandTo18Decimals(10));
      const tokens = await Promise.all(
        [pool.token0(), pool.token1()].map(async (t) => ethers.getContractAt('TestERC20', await t)),
      );
      return { pool, plugin, tokens: tokens as any as TestERC20[] };
    };

    const pluginFactory = await deployPluginFactory(ALL_FLAGS);
    const env = await createPool(pluginFactory, token0, token1);
    return { wallet, other, factory, callee, token2, pluginFactory, deployPluginFactory, createPool, ...env };
  }

  const swapFeeEvent = async (pool: AlgebraPool, tx: Promise<any>) => {
    const receipt = await (await tx).wait();
    const log = receipt.logs.map((l: any) => pool.interface.parseLog(l)).find((l: any) => l?.name === 'SwapFee');
    return log!.args;
  };

  it('is created for the pool and sets its config on initialize', async () => {
    const { pool, plugin, pluginFactory } = await loadFixture(fixture);
    expect(await pluginFactory.pluginByPool(pool)).to.eq(await plugin.getAddress());
    expect(await plugin.pool()).to.eq(await pool.getAddress());
    expect((await pool.globalState()).pluginConfig).to.eq(ALL_FLAGS);
  });

  it('can be deployed only by the Algebra factory', async () => {
    const { pluginFactory, pool, token2 } = await loadFixture(fixture);
    await expect(
      pluginFactory.beforeCreatePoolHook(pool, pool, pool, token2, token2, '0x'),
    ).to.be.revertedWithCustomError(pluginFactory, 'onlyAlgebraFactory');
  });

  it('rejects hook calls not from the pool', async () => {
    const { plugin, wallet } = await loadFixture(fixture);
    await expect(plugin.beforeSwap(wallet, wallet, true, 1, 0, false, '0x')).to.be.revertedWithCustomError(
      plugin,
      'onlyPool',
    );
    await expect(plugin.afterCross(true, 1, 1, 0, 0, 1)).to.be.revertedWithCustomError(plugin, 'onlyPool');
    await expect(plugin.afterSwap(wallet, wallet, true, 1, 0, 0, 0, 1, '0x')).to.be.revertedWithCustomError(
      plugin,
      'onlyPool',
    );
  });

  it('applies the dynamic fee', async () => {
    const { pool, callee, wallet } = await loadFixture(fixture);
    expect(await pool.getSwapFee(wallet, wallet, true, 1, 0, false, '0x')).to.eq(SWAP_FEE);
    const event = await swapFeeEvent(pool, callee.swapExact0For1(pool, 1000, wallet.address, MIN_SQRT_RATIO + 1n));
    expect(event.fee).to.eq(SWAP_FEE);
  });

  it('takes a share of the input and the output of an exactIn swap', async () => {
    const { pool, plugin, callee, wallet, tokens } = await loadFixture(fixture);
    const amount = expandTo18Decimals(1);
    const event = await swapFeeEvent(pool, callee.swapExact0For1(pool, amount, wallet.address, MIN_SQRT_RATIO + 1n));

    expect(event.pluginAmountIn).to.eq((amount * DELTA_SHARE) / SHARE);
    expect(event.pluginAmountOut).to.be.gt(0);
    expect(await tokens[0].balanceOf(plugin)).to.eq(event.pluginAmountIn);
    expect(await tokens[1].balanceOf(plugin)).to.eq(event.pluginAmountOut);
  });

  it('adds a share on top of the input of an exactOut swap', async () => {
    const { pool, plugin, callee, wallet, tokens } = await loadFixture(fixture);
    const event = await swapFeeEvent(
      pool,
      callee.swap1ForExact0(pool, expandTo18Decimals(1), wallet.address, MAX_SQRT_RATIO - 1n),
    );

    expect(event.pluginAmountIn).to.be.gt(0);
    expect(event.pluginAmountOut).to.eq(0);
    expect(await tokens[1].balanceOf(plugin)).to.eq(event.pluginAmountIn);
  });

  it('sees the whole swap fee across afterCross and afterSwap', async () => {
    const { pool, plugin, callee, wallet, tokens, token2, deployPluginFactory, createPool } =
      await loadFixture(fixture);
    // the same swap in a pool where the whole fee comes in afterSwap
    const withoutCross = await createPool(await deployPluginFactory(ALL_FLAGS & ~AFTER_CROSS), tokens[0], token2);
    // the same token is sold in both pools, it may be token1 in the second one
    const sameDirection = (await withoutCross.pool.token0()) === tokens[0].target;

    const amount = expandTo18Decimals(2);
    await callee.swapExact0For1(pool, amount, wallet.address, MIN_SQRT_RATIO + 1n);
    if (sameDirection) await callee.swapExact0For1(withoutCross.pool, amount, wallet.address, MIN_SQRT_RATIO + 1n);
    else await callee.swapExact1For0(withoutCross.pool, amount, wallet.address, MAX_SQRT_RATIO - 1n);

    expect(await plugin.crossedTicks()).to.be.gt(0);
    expect(await withoutCross.plugin.crossedTicks()).to.eq(0);
    expect(await plugin.totalSwapFee()).to.be.gt(0);
    expect(await plugin.totalSwapFee()).to.eq(await withoutCross.plugin.totalSwapFee());
  });

  it('stops the deltas if the pool administrator disables them', async () => {
    const { pool, plugin, callee, wallet, tokens } = await loadFixture(fixture);
    await pool.setPluginConfig(ALL_FLAGS & ~AMOUNT_DELTAS);

    const event = await swapFeeEvent(pool, callee.swapExact0For1(pool, 1000, wallet.address, MIN_SQRT_RATIO + 1n));
    expect([event.pluginAmountIn, event.pluginAmountOut]).to.deep.eq([0n, 0n]);
    expect(await tokens[0].balanceOf(plugin)).to.eq(0);
  });

  it('passes the position and flash hooks', async () => {
    const { pool, callee, wallet } = await loadFixture(fixture);
    await pool.burn(-120, 120, expandTo18Decimals(1), '0x');
    await pool.collect(wallet.address, -120, 120, 2n ** 128n - 1n, 2n ** 128n - 1n);
    await callee.flash(pool, wallet.address, 1000, 1000, 1010, 1010);
  });

  it('sends the collected deltas to the fee recipient', async () => {
    const { pool, plugin, callee, wallet, other, tokens } = await loadFixture(fixture);
    await callee.swapExact0For1(pool, expandTo18Decimals(1), wallet.address, MIN_SQRT_RATIO + 1n);
    const [amount0, amount1] = [await tokens[0].balanceOf(plugin), await tokens[1].balanceOf(plugin)];

    await expect(plugin.collectDeltas()).to.emit(plugin, 'DeltasCollected').withArgs(amount0, amount1);
    expect(await tokens[0].balanceOf(other)).to.eq(amount0);
    expect(await tokens[1].balanceOf(other)).to.eq(amount1);
    expect(await tokens[0].balanceOf(plugin)).to.eq(0);
  });
});

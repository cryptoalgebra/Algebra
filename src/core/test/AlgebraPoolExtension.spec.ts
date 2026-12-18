import { ethers } from 'hardhat';
import { Wallet, ZeroHash } from 'ethers';
import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from './shared/expect';
import { poolFixture } from './shared/fixtures';
import { encodePriceSqrt, expandTo18Decimals, getMinTick, getMaxTick, createPoolFunctions, MintFunction } from './shared/utilities';
import { MockTimeAlgebraPool, AlgebraFactory, TestERC20, TestAlgebraCallee, AlgebraPoolExtension } from '../typechain';

type ThenArg<T> = T extends PromiseLike<infer U> ? U : T;

describe('AlgebraPoolExtension', () => {
  let wallet: Wallet;
  let pool: MockTimeAlgebraPool;
  let factory: AlgebraFactory;
  let token0: TestERC20;
  let token1: TestERC20;
  let swapTarget: TestAlgebraCallee;
  let mint: MintFunction;
  let createPoolWrapped: ThenArg<ReturnType<typeof poolFixture>>['createPool'];

  beforeEach('deploy fixture', async () => {
    [wallet] = await (ethers as any).getSigners();
    let _createPool: ThenArg<ReturnType<typeof poolFixture>>['createPool'];
    ({
      token0,
      token1,
      factory,
      createPool: _createPool,
      swapTargetCallee: swapTarget,
    } = await loadFixture(poolFixture));

    createPoolWrapped = _createPool;
    pool = await createPoolWrapped();
    ({ mint } = createPoolFunctions({ token0, token1, swapTarget, pool }));

    await pool.initialize(encodePriceSqrt(1, 1));
    const minTick = getMinTick(60);
    const maxTick = getMaxTick(60);
    await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1000));
  });

  describe('#setTickFees', () => {
    const bottom = getMinTick(60);
    const top = getMaxTick(60);
    const tickIndex = (tick: number) => BigInt.asUintN(24, BigInt(tick));
    const pack = (tick: number, below: number, above: number) =>
      (1n << 56n) | (BigInt(above) << 40n) | (BigInt(below) << 24n) | tickIndex(tick);

    it('sets fees on both sides of initialized ticks and updates the current fee', async () => {
      const before = await pool.ticks(bottom);
      await expect(pool.setTickFees([pack(bottom, 65535, 100), pack(top, 100, 3000)], 100))
        .to.emit(pool, 'TickFees')
        .withArgs(bottom, 65535, 100, true)
        .and.to.emit(pool, 'TickFees')
        .withArgs(top, 100, 3000, true)
        .and.to.emit(pool, 'Fee')
        .withArgs(100);
      expect(await pool.tickFees(bottom)).to.deep.eq([65535n, 100n, true]);
      expect(await pool.tickFees(top)).to.deep.eq([100n, 3000n, true]);
      expect(await pool.ticks(bottom)).to.deep.eq(before);
      expect((await pool.globalState()).lastFee).to.eq(100);
    });

    it('distinguishes zero fees from clearing a tick and applies repeated entries in order', async () => {
      await pool.setTickFees([pack(bottom, 1, 2), pack(bottom, 0, 0)], 0);
      expect(await pool.tickFees(bottom)).to.deep.eq([0n, 0n, true]);
      expect((await pool.globalState()).lastFee).to.eq(0);
      await expect(pool.setTickFees([tickIndex(bottom)], 65535))
        .to.emit(pool, 'TickFees')
        .withArgs(bottom, 0, 0, false);
      expect(await pool.tickFees(bottom)).to.deep.eq([0n, 0n, false]);
      expect((await pool.globalState()).lastFee).to.eq(65535);
    });

    it('reverts the whole batch for an uninitialized tick', async () => {
      const { lastFee } = await pool.globalState();
      await expect(pool.setTickFees([pack(bottom, 1, 2), pack(0, 3, 4)], 5)).to.be.revertedWithCustomError(
        pool,
        'tickIsNotInitialized',
      );
      expect(await pool.tickFees(bottom)).to.deep.eq([0n, 0n, false]);
      expect((await pool.globalState()).lastFee).to.eq(lastFee);
    });

    it('rejects empty batches, reserved bits and nonzero fees on reset', async () => {
      for (const batch of [[], [pack(top, 1, 2) | (1n << 57n)], [tickIndex(top) | (1n << 24n)]]) {
        await expect(pool.setTickFees(batch, 1)).to.be.revertedWithCustomError(pool, 'invalidTickFees');
      }
    });

    it('allows the connected plugin and pool administrators only', async () => {
      const [, other] = await ethers.getSigners();
      const batch = [pack(top, 10, 20)];
      await expect(pool.connect(other).setTickFees(batch, 10)).to.be.revertedWithCustomError(pool, 'notAllowed');
      await pool.setPlugin(other.address);
      await pool.connect(other).setTickFees(batch, 10);
      await pool.setPlugin(wallet.address);
      await expect(pool.connect(other).setTickFees(batch, 20)).to.be.revertedWithCustomError(pool, 'notAllowed');
      await factory.grantRole(await factory.POOLS_ADMINISTRATOR_ROLE(), other.address);
      await pool.connect(other).setTickFees(batch, 20);
      expect((await pool.globalState()).lastFee).to.eq(20);
    });

    it('sets tick fees while dynamic fee is enabled', async () => {
      await pool.setPlugin(wallet.address);
      await pool.setPluginConfig(129);
      await pool.setTickFees([pack(top, 1, 2)], 1);
      expect(await pool.tickFees(top)).to.deep.eq([1n, 2n, true]);
      expect((await pool.globalState()).lastFee).to.eq(1);
    });

    it('clears fees on the last burn and leaves a reminted tick unconfigured', async () => {
      await mint(wallet.address, -60, 60, 1000n);
      await pool.setTickFees([pack(-60, 10, 20)], 20);
      await pool.burn(-60, 60, 500, '0x');
      expect(await pool.tickFees(-60)).to.deep.eq([10n, 20n, true]);
      await pool.burn(-60, 60, 500, '0x');
      expect(await pool.tickFees(-60)).to.deep.eq([0n, 0n, false]);
      await mint(wallet.address, -60, 60, 1000n);
      expect(await pool.tickFees(-60)).to.deep.eq([0n, 0n, false]);
    });
  });

  describe('extension deployment', () => {
    it('pool has an algebraPoolExtension with code', async () => {
      // a delegatecall to an address without code succeeds and does nothing, so non-zero is not enough
      const extensionAddress = await pool.algebraPoolExtension();
      expect(await ethers.provider.getCode(extensionAddress)).to.not.eq('0x');
    });
  });

  describe('extension stubs revert when called directly', () => {
    let extension: AlgebraPoolExtension;

    beforeEach(async () => {
      // Get the extension contract directly (from factory)
      const extensionAddress = await factory.poolExtension();
      extension = (await ethers.getContractAt('AlgebraPoolExtension', extensionAddress)) as any as AlgebraPoolExtension;
    });

    it('initialize succeeds', async () => {
      await expect(extension.initialize(encodePriceSqrt(1, 1))).to.not.be.reverted;
    });

    it('swap reverts', async () => {
      await expect(extension.swap(wallet.address, true, 100, 0n, '0x')).to.be.revertedWithCustomError(
        extension,
        'notAllowed'
      );
    });

    it('mint reverts', async () => {
      await expect(extension.mint(wallet.address, wallet.address, -100, 100, 1000, '0x')).to.be.revertedWithCustomError(
        extension,
        'notAllowed'
      );
    });

    it('burn reverts', async () => {
      await expect(extension.burn(-100, 100, 0, '0x')).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('collect reverts', async () => {
      await expect(extension.collect(wallet.address, -100, 100, 0, 0)).to.be.revertedWithCustomError(
        extension,
        'notAllowed'
      );
    });

    it('flash reverts', async () => {
      await expect(extension.flash(wallet.address, 0, 0, '0x')).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('sync reverts', async () => {
      await expect(extension.sync()).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('skim reverts', async () => {
      await expect(extension.skim()).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('claimCommunityFee reverts', async () => {
      await expect(extension.claimCommunityFee()).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('swapWithPaymentInAdvance reverts', async () => {
      await expect(
        extension.swapWithPaymentInAdvance(wallet.address, wallet.address, true, 100, 0n, '0x')
      ).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('getReserves reverts', async () => {
      await expect(extension.getReserves()).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('positions reverts', async () => {
      await expect(extension.positions(ZeroHash)).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('tickTreeRoot reverts', async () => {
      await expect(extension.tickTreeRoot()).to.be.revertedWithCustomError(extension, 'notAllowed');
    });

    it('tickTreeSecondLayer reverts', async () => {
      await expect(extension.tickTreeSecondLayer(0)).to.be.revertedWithCustomError(extension, 'notAllowed');
    });
  });
});

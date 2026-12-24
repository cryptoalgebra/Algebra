import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { MaxUint256, ZeroAddress } from 'ethers';
import { ethers } from 'hardhat';
import { PositionGuardTest__factory } from '../typechain';
import completeFixture from './shared/completeFixture';
import { MaxUint128 } from './shared/constants';
import { encodePriceSqrt } from './shared/encodePriceSqrt';
import { expect } from './shared/expect';

describe('NFPM position guard', () => {
  async function fixture() {
    const [owner] = await ethers.getSigners();
    const { factory, wnative, nftDescriptor, tokens } = await completeFixture();
    const manager = await new PositionGuardTest__factory(owner).deploy(factory, wnative, nftDescriptor, await factory.poolDeployer());
    const token = await ethers.deployContract('PositionGuardToken');
    const plugin = await ethers.deployContract('PositionGuardPlugin');
    const [token0, token1] = [await tokens[0].getAddress(), await token.getAddress()].sort((a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase())
    );
    await manager.createAndInitializePoolIfNecessary(token0, token1, ZeroAddress, encodePriceSqrt(1, 1), '0x');
    const pool = await ethers.getContractAt('IAlgebraPool', await factory.poolByPair(token0, token1));
    await pool.setPlugin(plugin);
    await pool.setPluginConfig(1 << 2); // BEFORE_POSITION_MODIFY_FLAG
    await token.approve(manager, MaxUint256);
    await tokens[0].approve(manager, MaxUint256);
    const amounts = { amount0Desired: 100, amount1Desired: 100, amount0Min: 0, amount1Min: 0, deadline: 1 };
    const mint = { ...amounts, token0, token1, deployer: ZeroAddress, tickLower: -600, tickUpper: 600, recipient: owner.address };
    const abi = manager.interface;
    const calls = {
      mint: abi.encodeFunctionData('mint', [mint]),
      increaseLiquidity: abi.encodeFunctionData('increaseLiquidity', [{ ...amounts, tokenId: 1 }]),
      decreaseLiquidity: abi.encodeFunctionData('decreaseLiquidity', [{ ...amounts, tokenId: 1, liquidity: 1 }]),
      collect: abi.encodeFunctionData('collect', [{ tokenId: 1, recipient: owner.address, amount0Max: 1, amount1Max: 1 }]),
      burn: abi.encodeFunctionData('burn', [1]),
    };
    const [asset0, asset1] = token0 === (await token.getAddress()) ? [token, tokens[0]] : [tokens[0], token];
    return { manager, plugin, token, pool, calls, mint, owner, asset0, asset1 };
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

  it('uses the correct fee checkpoint for each owner across a guarded liquidity change', async () => {
    const { manager, plugin, pool, asset0, secondOwner, initial, withdrawal, claim } = await loadFixture(sharedRange);
    // Distribute exactly one unit per active liquidity unit in each period, without moving the price.
    await asset0.transfer(pool, 2n * initial);
    const principal = await manager.decreaseLiquidity.staticCall(withdrawal);
    await manager.decreaseLiquidity(withdrawal);
    expect(await plugin.observedDecreaseLock()).to.equal(true);
    expect((await manager.positions(1)).tokensOwed0).to.equal(principal.amount0 + initial);

    const remaining = initial - withdrawal.liquidity;
    await asset0.transfer(pool, initial + remaining);
    await expect(manager.connect(secondOwner).collect({ ...claim, tokenId: 2, recipient: secondOwner.address }))
      .to.emit(asset0, 'Transfer').withArgs(await pool.getAddress(), secondOwner.address, 2n * initial);
    await expect(manager.collect(claim))
      .to.emit(asset0, 'Transfer').withArgs(await pool.getAddress(), claim.recipient, principal.amount0 + initial + remaining);
  });

  it('keeps pool liquidity equal to both NFT balances through a top-up and a full exit', async () => {
    const { manager, plugin, pool, initial, withdrawal, calls, claim } = await loadFixture(sharedRange);
    await manager.decreaseLiquidity(withdrawal);
    expect((await manager.positions(1)).liquidity).to.equal(initial - withdrawal.liquidity);
    expect(await pool.liquidity()).to.equal(2n * initial - withdrawal.liquidity);

    await manager.multicall([calls.increaseLiquidity]);
    const updated = 2n * initial - withdrawal.liquidity;
    expect(await plugin.observedIncreaseLock()).to.equal(true);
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
    await manager.collect({ ...claim, amount0Max: 1, amount1Max: 2 });
    expect(await plugin.observedCollectLock()).to.equal(true);
    const partial = await manager.positions(1);
    expect(partial.tokensOwed0).to.equal(first.amount0 - 1n);
    expect(partial.tokensOwed1).to.equal(first.amount1 - 2n);

    const second = await manager.decreaseLiquidity.staticCall(withdrawal);
    await manager.decreaseLiquidity(withdrawal);
    await manager.collect(claim);
    expect(await balances()).to.deep.equal([before0 + first.amount0 + second.amount0, before1 + first.amount1 + second.amount1]);
    const settled = await manager.positions(1);
    expect(settled.tokensOwed0).to.equal(0n);
    expect(settled.tokensOwed1).to.equal(0n);
  });

  it('holds the guard during the position hook and token payment, then releases it within the batch', async () => {
    const { manager, plugin, token, calls } = await loadFixture(fixture);
    const batch = [calls.mint, manager.interface.encodeFunctionData('guardEntered')];
    const [, result] = await manager.multicall.staticCall(batch);
    expect(manager.interface.decodeFunctionResult('guardEntered', result)[0]).to.equal(false);
    await manager.multicall(batch);
    expect(await plugin.observedLock()).to.equal(true);
    expect(await token.observedLock()).to.equal(true);
  });

  it('keeps the guard active through afterModifyPosition on both liquidity changes', async () => {
    const { manager, plugin, pool, calls } = await loadFixture(fixture);
    await manager.multicall([calls.mint]);
    await pool.setPluginConfig(1 << 3); // AFTER_POSITION_MODIFY_FLAG
    await manager.multicall([calls.increaseLiquidity, calls.decreaseLiquidity]);
    expect(await plugin.observedIncreaseLock()).to.equal(true);
    expect(await plugin.observedDecreaseLock()).to.equal(true);
  });

  for (const method of ['mint', 'increaseLiquidity', 'decreaseLiquidity', 'collect', 'burn'] as const) {
    it(`rejects ${method} while the position guard is held`, async () => {
      const { manager, calls } = await loadFixture(fixture);
      await expect(manager.guardedMulticall([calls[method]])).to.be.revertedWithCustomError(manager, 'ReentrancyGuardReentrantCall');
    });
  }
});

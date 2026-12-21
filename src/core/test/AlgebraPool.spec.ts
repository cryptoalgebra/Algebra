import { anyValue } from '@nomicfoundation/hardhat-chai-matchers/withArgs';
import { ethers } from 'hardhat';
import { AbiCoder, ContractTransactionReceipt, Wallet, MaxUint256, ZeroAddress, keccak256 } from 'ethers';
import { loadFixture, takeSnapshot } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from './shared/expect';

import { poolFixture } from './shared/fixtures';

import {
  expandTo18Decimals,
  FeeAmount,
  getPositionKey,
  getMaxTick,
  getMinTick,
  encodePriceSqrt,
  encodeCallback,
  createPoolFunctions,
  SwapFunction,
  MintFunction,
  FlashFunction,
  MaxUint128,
  MAX_SQRT_RATIO,
  MIN_SQRT_RATIO,
  SwapToPriceFunction,
  MAX_TICK,
  MIN_TICK,
} from './shared/utilities';

import {
  TestERC20,
  AlgebraFactory,
  MockTimeAlgebraPool,
  TestAlgebraSwapPay,
  TestAlgebraCallee,
  TestAlgebraReentrantCallee,
  MockPoolPlugin,
  TickMathTest,
  PriceMovementMathTest,
  IERC20Minimal,
} from '../typechain';

describe('AlgebraPool', () => {
  let wallet: Wallet, other: Wallet;

  let token0: TestERC20;
  let token1: TestERC20;

  let factory: AlgebraFactory;
  let pool: MockTimeAlgebraPool;

  let swapTarget: TestAlgebraCallee;

  let swapToLowerPrice: SwapToPriceFunction;
  let swapToHigherPrice: SwapToPriceFunction;
  let swapExact0For1SupportingFee: SwapFunction;
  let swapExact1For0SupportingFee: SwapFunction;
  let swapExact0For1: SwapFunction;
  let swap0ForExact1: SwapFunction;
  let swapExact1For0: SwapFunction;

  let tickSpacing: number;

  let minTick: number;
  let maxTick: number;

  let mint: MintFunction;
  let flash: FlashFunction;

  let vaultAddress: string;

  const poolCreatedFixture = async () => {
    const fixture = await poolFixture();
    return { ...fixture, pool: await fixture.createPool() };
  };

  beforeEach('deploy fixture', async () => {
    [wallet, other] = await (ethers as any).getSigners();
    let vault;
    ({ token0, token1, factory, vault, pool, swapTargetCallee: swapTarget } = await loadFixture(poolCreatedFixture));
    vaultAddress = await vault.getAddress();
    ({
      swapToLowerPrice,
      swapToHigherPrice,
      swapExact0For1,
      swapExact0For1SupportingFee,
      swap0ForExact1,
      swapExact1For0,
      swapExact1For0SupportingFee,
      mint,
      flash,
    } = createPoolFunctions({
      token0,
      token1,
      swapTarget,
      pool,
    }));
    minTick = getMinTick(60);
    maxTick = getMaxTick(60);
    tickSpacing = 60;
  });

  it('constructor initializes immutables', async () => {
    expect(await pool.factory()).to.eq(await factory.getAddress());
    expect(await pool.token0()).to.eq(await token0.getAddress());
    expect(await pool.token1()).to.eq(await token1.getAddress());
    expect(await pool.maxLiquidityPerTick()).to.eq(BigInt('191757638537527648490752896198553'));
  });

  it('_blockTimestamp works', async () => {
    expect(await pool.checkBlockTimestamp()).to.be.eq(true);
  });

  it('isUnlocked', async () => {
    expect(await pool.isUnlocked()).to.be.true; // false checked inside of TestAlgebraReentrantCallee.sol
  });

  it('tickTreeRoot is clear', async () => {
    expect(await pool.tickTreeRoot()).to.be.eq(0);
  });

  describe('#initialize', () => {
    it('fails if already initialized', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await expect(pool.initialize(encodePriceSqrt(1, 1))).to.be.revertedWithCustomError(pool, 'alreadyInitialized');
    });
    it('fails if starting price is out of range', async () => {
      await expect(pool.initialize(1)).to.be.revertedWithCustomError(pool, 'priceOutOfRange');
      await expect(pool.initialize(MIN_SQRT_RATIO - 1n)).to.be.revertedWithCustomError(pool, 'priceOutOfRange');
      await expect(pool.initialize(MAX_SQRT_RATIO)).to.be.revertedWithCustomError(pool, 'priceOutOfRange');
      await expect(pool.initialize(2n ** 160n - 1n)).to.be.revertedWithCustomError(pool, 'priceOutOfRange');
    });
    it('fails if community fee nonzero without vault', async () => {
      await factory.setDefaultCommunityFee(100);
      await pool.setCommunityVault(ZeroAddress);
      await expect(pool.initialize(MIN_SQRT_RATIO)).to.be.revertedWithCustomError(pool, 'invalidNewCommunityFee');
    });
    it('can be initialized at MIN_SQRT_RATIO', async () => {
      await pool.initialize(MIN_SQRT_RATIO);
      expect((await pool.globalState()).tick).to.eq(getMinTick(1));
    });
    it('can be initialized at MAX_SQRT_RATIO - 1', async () => {
      await pool.initialize(MAX_SQRT_RATIO - 1n);
      expect((await pool.globalState()).tick).to.eq(getMaxTick(1) - 1);
    });
    it('sets initial variables and emits an Initialize event with the input tick', async () => {
      const initPrice = encodePriceSqrt(1, 2);
      await expect(pool.initialize(initPrice)).to.emit(pool, 'Initialize').withArgs(initPrice, -6932);

      const { price, tick } = await pool.globalState();
      expect(price).to.eq(initPrice);
      expect(tick).to.eq(-6932);
    });
    it('applies the default configuration and emits its events', async () => {
      const price = encodePriceSqrt(1, 2);
      await expect(pool.initialize(price))
        .to.emit(pool, 'TickSpacing')
        .withArgs(tickSpacing)
        .to.emit(pool, 'CommunityFee')
        .withArgs(0);
      expect(await pool.tickSpacing()).to.eq(tickSpacing);
      expect((await pool.globalState()).communityFee).to.eq(0);
    });
    it('replaces the fee, tick spacing and community fee set before it with the factory defaults, keeps the rest', async () => {
      // the setters do not require an initialized pool
      const plugin = await (await ethers.getContractFactory('MockPoolPlugin')).deploy(pool);
      await pool.setPlugin(plugin);
      await pool.setPluginConfig(1);
      await pool.setFee(1000);
      await pool.setTickSpacing(10);
      await pool.setCommunityFee(100);
      // the defaults are read at initialize, not at pool creation
      await factory.setDefaultFee(700);

      await pool.initialize(encodePriceSqrt(1, 1));
      const { lastFee, communityFee, pluginConfig } = await pool.globalState();
      expect([lastFee, communityFee, await pool.tickSpacing()]).to.deep.eq([700n, 0n, BigInt(tickSpacing)]);
      expect([await pool.plugin(), pluginConfig, await pool.communityVault()]).to.deep.eq([
        await plugin.getAddress(),
        1n,
        vaultAddress,
      ]);
    });
  });

  it('safelyGetStateOfAMM', async () => {
    await pool.initialize(encodePriceSqrt(1, 1));

    const state = await pool.safelyGetStateOfAMM();
    expect(state.sqrtPrice).to.eq(encodePriceSqrt(1, 1));
    expect(state.tick).to.eq(0);

    // revert case checked inside of TestAlgebraReentrantCallee.sol
  });

  describe('#mint', () => {
    it('fails if not initialized', async () => {
      await expect(mint(wallet.address, -tickSpacing, tickSpacing, 1)).to.be.revertedWithCustomError(
        pool,
        'notInitialized'
      );
      await expect(mint(wallet.address, getMinTick(1), getMaxTick(1), 100)).to.be.revertedWithCustomError(
        pool,
        'notInitialized'
      );
      await expect(mint(wallet.address, 0, getMaxTick(1), 100)).to.be.revertedWithCustomError(pool, 'notInitialized');
      await expect(mint(wallet.address, getMinTick(1), 0, 100)).to.be.revertedWithCustomError(pool, 'notInitialized');
      await expect(mint(wallet.address, getMaxTick(1) - 1, getMaxTick(1), 100)).to.be.revertedWithCustomError(
        pool,
        'notInitialized'
      );
      await expect(mint(wallet.address, getMinTick(1), getMinTick(1) + 1, 100)).to.be.revertedWithCustomError(
        pool,
        'notInitialized'
      );
    });
    describe('after initialization', () => {
      beforeEach('initialize the pool at price of 10:1', async () => {
        await pool.initialize(encodePriceSqrt(1, 10));
        await mint(wallet.address, minTick, maxTick, 3161);
      });

      describe('failure cases', () => {
        describe('underpayment', () => {
          let payer: TestAlgebraSwapPay;

          beforeEach(async () => {
            const factory = await ethers.getContractFactory('TestAlgebraSwapPay');
            payer = (await factory.deploy()) as any as TestAlgebraSwapPay;
            await token0.approve(payer, 2n ** 256n - 1n);
            await token1.approve(payer, 2n ** 256n - 1n);
          });

          it('fails if either token is paid 0', async () => {
            await expect(
              payer.mint(pool, wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 100, 0, 100)
            ).to.be.revertedWithCustomError(pool, 'zeroLiquidityActual');
            await expect(payer.mint(pool, wallet.address, -22980, 0, 10000, 0, 100)).to.be.revertedWithCustomError(
              pool,
              'zeroLiquidityActual'
            );
            await expect(
              payer.mint(pool, wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 100, 100, 0)
            ).to.be.revertedWithCustomError(pool, 'zeroLiquidityActual');
            await expect(
              payer.mint(
                pool,
                wallet.address,
                minTick + tickSpacing,
                Math.floor((-23028 - tickSpacing) / tickSpacing) * tickSpacing,
                10000,
                100,
                0
              )
            ).to.be.revertedWithCustomError(pool, 'zeroLiquidityActual');
          });

          it('fails if either token is hardly underpaid', async () => {
            await expect(
              payer.mint(
                pool,
                wallet.address,
                minTick + tickSpacing,
                maxTick - tickSpacing,
                100,
                1,
                expandTo18Decimals(100)
              )
            ).to.be.revertedWithCustomError(pool, 'zeroLiquidityActual');

            await swapToHigherPrice(encodePriceSqrt(10, 1), wallet.address);
            await expect(
              payer.mint(
                pool,
                wallet.address,
                minTick + tickSpacing,
                maxTick - tickSpacing,
                100,
                expandTo18Decimals(100),
                1
              )
            ).to.be.revertedWithCustomError(pool, 'zeroLiquidityActual');
          });
        });

        it('fails if ticks are inverted or out of range', async () => {
          await expect(mint(wallet.address, 1, 0, 1)).to.be.revertedWithCustomError(pool, 'topTickLowerOrEqBottomTick');
          await expect(mint(wallet.address, 0, 0, 1)).to.be.revertedWithCustomError(pool, 'topTickLowerOrEqBottomTick');
          await expect(mint(wallet.address, -887273, 0, 1)).to.be.revertedWithCustomError(
            pool,
            'bottomTickLowerThanMIN'
          );
          await expect(mint(wallet.address, 0, 887273, 1)).to.be.revertedWithCustomError(pool, 'topTickAboveMAX');
        });
        it('fails if invalid tickspacing', async () => {
          await expect(mint(wallet.address, tickSpacing - 1, tickSpacing * 2 - 1, 1)).to.be.revertedWithCustomError(
            pool,
            'tickIsNotSpaced'
          );
          await expect(mint(wallet.address, -(tickSpacing - 1), 0, 1)).to.be.revertedWithCustomError(
            pool,
            'tickIsNotSpaced'
          );
          await expect(mint(wallet.address, 0, tickSpacing - 1, 1)).to.be.revertedWithCustomError(
            pool,
            'tickIsNotSpaced'
          );
        });

        it('fails if amount exceeds the max', async () => {
          const maxLiquidityGross = await pool.maxLiquidityPerTick();
          await expect(
            mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, maxLiquidityGross + 1n)
          ).to.be.revertedWithCustomError(pool, 'liquidityOverflow');
          await expect(mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, maxLiquidityGross)).to.not.be
            .reverted;
        });

        it('fails if amount exceeds the max uint128', async () => {
          await expect(
            mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, MaxUint128)
          ).to.be.revertedWithoutReason();
        });

        it('fails if amount exceeds the 2**127', async () => {
          await expect(
            mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 2n ** 127n)
          ).to.be.revertedWithoutReason();
        });

        it('fails if total amount at tick exceeds the max', async () => {
          await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 1000);

          const maxLiquidityGross = await pool.maxLiquidityPerTick();
          await expect(
            mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, maxLiquidityGross - 1000n + 1n)
          ).to.be.revertedWithCustomError(pool, 'liquidityOverflow');
          await expect(
            mint(wallet.address, minTick + tickSpacing * 2, maxTick - tickSpacing, maxLiquidityGross - 1000n + 1n)
          ).to.be.revertedWithCustomError(pool, 'liquidityOverflow');
          await expect(
            mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing * 2, maxLiquidityGross - 1000n + 1n)
          ).to.be.revertedWithCustomError(pool, 'liquidityOverflow');
          await expect(mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, maxLiquidityGross - 1000n)).to
            .not.be.reverted;
        });
        it('fails if amount is 0', async () => {
          await expect(
            mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 0)
          ).to.be.revertedWithCustomError(pool, 'zeroLiquidityDesired');
        });
      });

      describe('success cases', () => {
        afterEach('check reserves', async () => {
          const reserves = await pool.getReserves();
          const balances = [await token0.balanceOf(pool), await token1.balanceOf(pool)];

          expect(reserves[0]).to.be.eq(balances[0]);
          expect(reserves[1]).to.be.eq(balances[1]);
        });

        it('initial balances', async () => {
          expect(await token0.balanceOf(pool)).to.eq(9996);
          expect(await token1.balanceOf(pool)).to.eq(1000);
        });

        it('initial tick', async () => {
          expect((await pool.globalState()).tick).to.eq(-23028);
        });

        it('emits event', async () => {
          await expect(mint(wallet.address, 0, tickSpacing, expandTo18Decimals(1)))
            .to.emit(pool, 'Mint')
            .withArgs(
              await swapTarget.getAddress(),
              wallet.address,
              0,
              tickSpacing,
              expandTo18Decimals(1),
              '2995354955910781',
              0
            );
        });

        const hasRefund = async (_receipt: ContractTransactionReceipt | null, _token: IERC20Minimal, to: string) => {
          const tokenAddress = await _token.getAddress();
          if (!_receipt) return false;
          return _receipt.logs?.some((x) => {
            if (x.address != tokenAddress) return false;
            const decoded = _token.interface.parseLog({ topics: [...x.topics], data: x.data });
            if (!decoded) return false;

            return decoded.name == 'Transfer' && decoded.args && decoded.args[1] == to;
          });
        };

        it('refund if overpayment', async () => {
          const factory = await ethers.getContractFactory('TestAlgebraSwapPay');
          let payer = (await factory.deploy()) as any as TestAlgebraSwapPay;
          await token0.approve(payer, 2n ** 256n - 1n);
          await token1.approve(payer, 2n ** 256n - 1n);

          const receipt = await (
            await payer.mint(
              pool,
              wallet.address,
              minTick + tickSpacing,
              maxTick - tickSpacing,
              10,
              expandTo18Decimals(1000),
              expandTo18Decimals(1000)
            )
          ).wait();

          const hasRefund0 = await hasRefund(receipt, token0, wallet.address);
          const hasRefund1 = await hasRefund(receipt, token1, wallet.address);

          expect(hasRefund0).to.be.true;
          expect(hasRefund1).to.be.true;
        });

        it('do not refund if not overpaid', async () => {
          const factory = await ethers.getContractFactory('TestAlgebraSwapPay');
          let payer = (await factory.deploy()) as any as TestAlgebraSwapPay;
          await token0.approve(payer, 2n ** 256n - 1n);
          await token1.approve(payer, 2n ** 256n - 1n);

          const tx = await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, expandTo18Decimals(1000));

          const receipt = await tx.wait();

          const hasRefund0 = await hasRefund(receipt, token0, wallet.address);
          const hasRefund1 = await hasRefund(receipt, token1, wallet.address);

          expect(hasRefund0).to.be.false;
          expect(hasRefund1).to.be.false;
        });

        describe('underpayment', () => {
          let payer: TestAlgebraSwapPay;
          beforeEach(async () => {
            const factory = await ethers.getContractFactory('TestAlgebraSwapPay');
            payer = (await factory.deploy()) as any as TestAlgebraSwapPay;
            await token0.approve(payer, 2n ** 256n - 1n);
            await token1.approve(payer, 2n ** 256n - 1n);
          });

          // asks for 1000000 liquidity: only what was paid for is minted and the rest of the payment comes back
          const mintUnderpaid = async (
            pay0: number,
            pay1: number,
            liquidity: number,
            amount0: number,
            amount1: number
          ) => {
            const [bottomTick, topTick] = [minTick + tickSpacing, maxTick - tickSpacing];
            const [balance0, balance1] = [
              await token0.balanceOf(wallet.address),
              await token1.balanceOf(wallet.address),
            ];
            await expect(payer.mint(pool, wallet.address, bottomTick, topTick, 1000000, pay0, pay1))
              .to.emit(pool, 'Mint')
              .withArgs(await payer.getAddress(), wallet.address, bottomTick, topTick, liquidity, amount0, amount1);
            expect(balance0 - (await token0.balanceOf(wallet.address))).to.eq(amount0);
            expect(balance1 - (await token1.balanceOf(wallet.address))).to.eq(amount1);
          };

          it('handle underpayment in both tokens', async () => {
            await mintUnderpaid(100, 100, 31, 99, 10);
          });

          it('handle underpayment in both tokens, token0 less', async () => {
            await mintUnderpaid(50, 100, 15, 48, 5);
          });

          it('handle underpayment in both tokens, token1 less', async () => {
            await mintUnderpaid(100, 50, 31, 99, 10);
          });

          it('handle underpayment in token0', async () => {
            await mintUnderpaid(100, 100000000, 31, 99, 10);
          });

          it('handle underpayment in token1', async () => {
            await mintUnderpaid(100000000, 100, 316, 1000, 100);
          });
        });

        describe('above current price', () => {
          it('transfers token0 only', async () => {
            const poolAddress = await pool.getAddress();
            await expect(mint(wallet.address, -22980, 0, 10000))
              .to.emit(token0, 'Transfer')
              .withArgs(wallet.address, poolAddress, 21549)
              .to.not.emit(token1, 'Transfer');
            expect(await token0.balanceOf(pool)).to.eq(9996 + 21549);
            expect(await token1.balanceOf(pool)).to.eq(1000);
          });

          it('max tick with max leverage', async () => {
            await mint(wallet.address, maxTick - tickSpacing, maxTick, 2n ** 102n);
            expect(await token0.balanceOf(pool)).to.eq(9996 + 828011525);
            expect(await token1.balanceOf(pool)).to.eq(1000);
          });

          it('works for max tick', async () => {
            await expect(mint(wallet.address, -22980, maxTick, 10000))
              .to.emit(token0, 'Transfer')
              .withArgs(wallet.address, await pool.getAddress(), 31549);
            expect(await token0.balanceOf(pool)).to.eq(9996 + 31549);
            expect(await token1.balanceOf(pool)).to.eq(1000);
          });

          it('removing works', async () => {
            await mint(wallet.address, -240, 0, 10000);
            await pool.burn(-240, 0, 10000, '0x');
            const { amount0, amount1 } = await pool.collect.staticCall(wallet.address, -240, 0, MaxUint128, MaxUint128);
            expect(amount0, 'amount0').to.eq(120);
            expect(amount1, 'amount1').to.eq(0);
          });

          it('removing works with min amounts', async () => {
            await mint(wallet.address, -240, 0, 10000);
            await pool.burn(-240, 0, 10000, '0x');
            const { amount0, amount1 } = await pool.collect.staticCall(wallet.address, -240, 0, 1, 1);
            expect(amount0, 'amount0').to.eq(1);
            expect(amount1, 'amount1').to.eq(0);
          });

          it('removing works after tickSpacing increase', async () => {
            await mint(wallet.address, -240, 0, 10000);
            await pool.setTickSpacing(100);
            await pool.burn(-240, 0, 10000, '0x');
            const { amount0, amount1 } = await pool.collect.staticCall(wallet.address, -240, 0, MaxUint128, MaxUint128);
            expect(amount0, 'amount0').to.eq(120);
            expect(amount1, 'amount1').to.eq(0);
          });

          it('removing works after tickSpacing decrease', async () => {
            await mint(wallet.address, -240, 0, 10000);
            await pool.setTickSpacing(1);
            await pool.burn(-240, 0, 10000, '0x');
            const { amount0, amount1 } = await pool.collect.staticCall(wallet.address, -240, 0, MaxUint128, MaxUint128);
            expect(amount0, 'amount0').to.eq(120);
            expect(amount1, 'amount1').to.eq(0);
          });

          it('adds liquidity to liquidityTotal', async () => {
            await mint(wallet.address, -240, 0, 100);
            expect((await pool.ticks(-240)).liquidityTotal).to.eq(100);
            expect((await pool.ticks(0)).liquidityTotal).to.eq(100);
            expect((await pool.ticks(tickSpacing)).liquidityTotal).to.eq(0);
            expect((await pool.ticks(tickSpacing * 2)).liquidityTotal).to.eq(0);
            await mint(wallet.address, -240, tickSpacing, 150);
            expect((await pool.ticks(-240)).liquidityTotal).to.eq(250);
            expect((await pool.ticks(0)).liquidityTotal).to.eq(100);
            expect((await pool.ticks(tickSpacing)).liquidityTotal).to.eq(150);
            expect((await pool.ticks(tickSpacing * 2)).liquidityTotal).to.eq(0);
            await mint(wallet.address, 0, tickSpacing * 2, 60);
            expect((await pool.ticks(-240)).liquidityTotal).to.eq(250);
            expect((await pool.ticks(0)).liquidityTotal).to.eq(160);
            expect((await pool.ticks(tickSpacing)).liquidityTotal).to.eq(150);
            expect((await pool.ticks(tickSpacing * 2)).liquidityTotal).to.eq(60);
          });

          it('removes liquidity from liquidityTotal', async () => {
            await mint(wallet.address, -240, 0, 100);
            await mint(wallet.address, -240, 0, 40);
            await pool.burn(-240, 0, 90, '0x');
            expect((await pool.ticks(-240)).liquidityTotal).to.eq(50);
            expect((await pool.ticks(0)).liquidityTotal).to.eq(50);
          });

          it('clears tick lower if last position is removed', async () => {
            await mint(wallet.address, -240, 0, 100);
            await pool.burn(-240, 0, 100, '0x');
            const { liquidityTotal, outerFeeGrowth0Token, outerFeeGrowth1Token } = await pool.ticks(-240);
            expect(liquidityTotal).to.eq(0);
            expect(outerFeeGrowth0Token).to.eq(0);
            expect(outerFeeGrowth1Token).to.eq(0);
          });

          it('clears tick upper if last position is removed', async () => {
            await mint(wallet.address, -240, 0, 100);
            await pool.burn(-240, 0, 100, '0x');
            const { liquidityTotal, outerFeeGrowth0Token, outerFeeGrowth1Token } = await pool.ticks(0);
            expect(liquidityTotal).to.eq(0);
            expect(outerFeeGrowth0Token).to.eq(0);
            expect(outerFeeGrowth1Token).to.eq(0);
          });
          it('only clears the tick that is not used at all', async () => {
            await mint(wallet.address, -240, 0, 100);
            await mint(wallet.address, -tickSpacing, 0, 250);
            await pool.burn(-240, 0, 100, '0x');

            let { liquidityTotal, outerFeeGrowth0Token, outerFeeGrowth1Token } = await pool.ticks(-240);
            expect(liquidityTotal).to.eq(0);
            expect(outerFeeGrowth0Token).to.eq(0);
            expect(outerFeeGrowth1Token).to.eq(0);
            ({ liquidityTotal, outerFeeGrowth0Token, outerFeeGrowth1Token } = await pool.ticks(-tickSpacing));
            expect(liquidityTotal).to.eq(250);
            expect(outerFeeGrowth0Token).to.eq(0);
            expect(outerFeeGrowth1Token).to.eq(0);
          });
        });

        describe('including current price', () => {
          it('price within range: transfers current price of both tokens', async () => {
            const poolAddress = await pool.getAddress();
            await expect(mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 100))
              .to.emit(token0, 'Transfer')
              .withArgs(wallet.address, poolAddress, 317)
              .to.emit(token1, 'Transfer')
              .withArgs(wallet.address, poolAddress, 32);
            expect(await token0.balanceOf(pool)).to.eq(9996 + 317);
            expect(await token1.balanceOf(pool)).to.eq(1000 + 32);
          });

          it('initializes lower tick', async () => {
            await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 100);
            const { liquidityTotal } = await pool.ticks(minTick + tickSpacing);
            expect(liquidityTotal).to.eq(100);
          });

          it('initializes upper tick', async () => {
            await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 100);
            const { liquidityTotal } = await pool.ticks(maxTick - tickSpacing);
            expect(liquidityTotal).to.eq(100);
          });

          it('works for min/max tick', async () => {
            const poolAddress = await pool.getAddress();
            await expect(mint(wallet.address, minTick, maxTick, 10000))
              .to.emit(token0, 'Transfer')
              .withArgs(wallet.address, poolAddress, 31623)
              .to.emit(token1, 'Transfer')
              .withArgs(wallet.address, poolAddress, 3163);
            expect(await token0.balanceOf(pool)).to.eq(9996 + 31623);
            expect(await token1.balanceOf(pool)).to.eq(1000 + 3163);
          });

          it('removing works', async () => {
            await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 100);
            await pool.burn(minTick + tickSpacing, maxTick - tickSpacing, 100, '0x');
            const { amount0, amount1 } = await pool.collect.staticCall(
              wallet.address,
              minTick + tickSpacing,
              maxTick - tickSpacing,
              MaxUint128,
              MaxUint128
            );
            expect(amount0, 'amount0').to.eq(316);
            expect(amount1, 'amount1').to.eq(31);
          });
        });

        describe('below current price', () => {
          it('transfers token1 only', async () => {
            await expect(mint(wallet.address, -46080, -23040, 10000))
              .to.emit(token1, 'Transfer')
              .withArgs(wallet.address, await pool.getAddress(), 2162)
              .to.not.emit(token0, 'Transfer');
            expect(await token0.balanceOf(pool)).to.eq(9996);
            expect(await token1.balanceOf(pool)).to.eq(1000 + 2162);
          });

          it('min tick with max leverage', async () => {
            await mint(wallet.address, minTick, minTick + tickSpacing, 2n ** 102n);
            expect(await token0.balanceOf(pool)).to.eq(9996);
            expect(await token1.balanceOf(pool)).to.eq(1000 + 828011520);
          });

          it('works for min tick', async () => {
            await expect(mint(wallet.address, minTick, -23040, 10000))
              .to.emit(token1, 'Transfer')
              .withArgs(wallet.address, await pool.getAddress(), 3161);
            expect(await token0.balanceOf(pool)).to.eq(9996);
            expect(await token1.balanceOf(pool)).to.eq(1000 + 3161);
          });

          it('removing works', async () => {
            await mint(wallet.address, -46080, -46020, 10000);
            await pool.burn(-46080, -46020, 10000, '0x');
            const { amount0, amount1 } = await pool.collect.staticCall(
              wallet.address,
              -46080,
              -46020,
              MaxUint128,
              MaxUint128
            );
            expect(amount0, 'amount0').to.eq(0);
            expect(amount1, 'amount1').to.eq(3);
          });
        });
      });

      it('poke is not happened on uninitialized position', async () => {
        await mint(other.address, minTick + tickSpacing, maxTick - tickSpacing, expandTo18Decimals(1));
        await swapExact0For1(expandTo18Decimals(1) / 10n, wallet.address);
        await swapExact1For0(expandTo18Decimals(1) / 100n, wallet.address);

        await expect(pool.burn(minTick + tickSpacing, maxTick - tickSpacing, 0, '0x')).to.be.not.reverted;
        let {
          liquidity: l0,
          innerFeeGrowth0Token: ifg0,
          innerFeeGrowth1Token: ifg1,
          fees1: f1,
          fees0: f0,
        } = await pool.positions(
          await pool.getKeyForPosition(wallet.address, minTick + tickSpacing, maxTick - tickSpacing)
        );

        expect(l0).to.eq(0);
        expect(f0, 'tokens owed 0 before np').to.eq(0);
        expect(f1, 'tokens owed 1 before np').to.eq(0);
        expect(ifg0).to.eq('0');
        expect(ifg1).to.eq('0');

        await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, 1);
        let { liquidity, innerFeeGrowth0Token, innerFeeGrowth1Token, fees1, fees0 } = await pool.positions(
          await pool.getKeyForPosition(wallet.address, minTick + tickSpacing, maxTick - tickSpacing)
        );
        expect(liquidity).to.eq(1);
        expect(fees0, 'tokens owed 0 before').to.eq(0);
        expect(fees1, 'tokens owed 1 before').to.eq(0);
        expect(innerFeeGrowth0Token).to.eq('17014118346046869391540638517434263');
        expect(innerFeeGrowth1Token).to.eq('1701411834604686939154063851743426');

        await pool.burn(minTick + tickSpacing, maxTick - tickSpacing, 1, '0x');
        ({ liquidity, innerFeeGrowth0Token, innerFeeGrowth1Token, fees1, fees0 } = await pool.positions(
          await pool.getKeyForPosition(wallet.address, minTick + tickSpacing, maxTick - tickSpacing)
        ));
        expect(liquidity).to.eq(0);
        expect(innerFeeGrowth0Token).to.eq('17014118346046869391540638517434263');
        expect(innerFeeGrowth1Token).to.eq('1701411834604686939154063851743426');
        expect(fees0, 'tokens owed 0 after').to.eq(3);
        expect(fees1, 'tokens owed 1 after').to.eq(0);
      });
    });
  });

  describe('#burn', () => {
    beforeEach('initialize at zero tick', () => initializeAtZeroTick(pool));

    async function checkTickIsClear(tick: number) {
      const { liquidityTotal, outerFeeGrowth0Token, outerFeeGrowth1Token, liquidityDelta } = await pool.ticks(tick);
      expect(liquidityTotal).to.eq(0);
      expect(outerFeeGrowth0Token).to.eq(0);
      expect(outerFeeGrowth1Token).to.eq(0);
      expect(liquidityDelta).to.eq(0);
    }

    async function checkTickIsNotClear(tick: number) {
      const { liquidityTotal } = await pool.ticks(tick);
      expect(liquidityTotal).to.not.eq(0);
    }

    it('does not clear the position fee growth snapshot if no more liquidity', async () => {
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(other.address, minTick, maxTick, expandTo18Decimals(1));
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await swapExact1For0(expandTo18Decimals(1), wallet.address);
      await pool.connect(other).burn(minTick, maxTick, expandTo18Decimals(1), '0x');
      const { liquidity, fees0, fees1, innerFeeGrowth0Token, innerFeeGrowth1Token } = await pool.positions(
        await pool.getKeyForPosition(other.address, minTick, maxTick)
      );
      expect(liquidity).to.eq(0);
      expect(fees0).to.not.eq(0);
      expect(fees1).to.not.eq(0);
      expect(innerFeeGrowth0Token).to.eq('56713727820156410577229101238628035');
      expect(innerFeeGrowth1Token).to.eq('56713727820156410577229101238628035');
    });

    it('clears the tick if its the last position using it', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await pool.burn(bottomTick, topTick, 1, '0x');
      await checkTickIsClear(bottomTick);
      await checkTickIsClear(topTick);
    });

    it('clears the tick if its the last position using it after tickSpacing increase', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await pool.setTickSpacing(200);
      await pool.burn(bottomTick, topTick, 1, '0x');
      await checkTickIsClear(bottomTick);
      await checkTickIsClear(topTick);
    });

    it('clears only the lower tick if upper is still used', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await mint(wallet.address, bottomTick + tickSpacing, topTick, 1);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await pool.burn(bottomTick, topTick, 1, '0x');
      await checkTickIsClear(bottomTick);
      await checkTickIsNotClear(topTick);
    });

    it('clears only the lower tick if upper is still used after tickSpacing decrease', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await mint(wallet.address, bottomTick + tickSpacing, topTick, 1);
      await pool.setTickSpacing(5);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await pool.burn(bottomTick, topTick, 1, '0x');
      await checkTickIsClear(bottomTick);
      await checkTickIsNotClear(topTick);
    });

    it('clears only the upper tick if lower is still used', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await mint(wallet.address, bottomTick, topTick - tickSpacing, 1);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await pool.burn(bottomTick, topTick, 1, '0x');
      await checkTickIsNotClear(bottomTick);
      await checkTickIsClear(topTick);
    });

    it('clears only the upper tick if lower is still used after tickSpacing increase', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await mint(wallet.address, bottomTick, topTick - tickSpacing, 1);
      await pool.setTickSpacing(100);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await pool.burn(bottomTick, topTick, 1, '0x');
      await checkTickIsNotClear(bottomTick);
      await checkTickIsClear(topTick);
    });

    it('fails when try to burn with incorrect ticks', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await expect(pool.burn(topTick, bottomTick, 1, '0x')).to.be.revertedWithCustomError(
        pool,
        'topTickLowerOrEqBottomTick'
      );
    });

    it('fails when try to burn max uint128 value', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await expect(pool.burn(bottomTick, topTick, 2n ** 128n - 1n, '0x')).to.be.revertedWithCustomError(
        pool,
        'arithmeticError'
      );
    });

    it('fails when try to burn max int128 + 1 value', async () => {
      const bottomTick = minTick + tickSpacing;
      const topTick = maxTick - tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await mint(wallet.address, bottomTick, topTick, 1);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await expect(pool.burn(bottomTick, topTick, 2n ** 127n, '0x')).to.be.revertedWithCustomError(
        pool,
        'arithmeticError'
      );
    });

    it('do not emit event after poke on empty position', async () => {
      const bottomTick = minTick + 2 * tickSpacing;
      const topTick = maxTick - 2 * tickSpacing;
      // some activity that would make the ticks non-zero
      await pool.advanceTime(10);
      await expect(pool.burn(bottomTick, topTick, 0, '0x')).to.not.emit(pool, 'Burn');
    });
  });

  // the combined amount of liquidity that the pool is initialized with (including the 1 minimum liquidity that is burned)
  const initializeLiquidityAmount = expandTo18Decimals(2);
  async function initializeAtZeroTick(pool: MockTimeAlgebraPool): Promise<void> {
    await pool.initialize(encodePriceSqrt(1, 1));
    const tickSpacing = Number(await pool.tickSpacing());
    const [min, max] = [getMinTick(tickSpacing), getMaxTick(tickSpacing)];
    await mint(wallet.address, min, max, initializeLiquidityAmount);
  }

  describe('miscellaneous mint tests', () => {
    beforeEach('initialize at zero tick', async () => {
      await initializeAtZeroTick(pool);
    });

    it('mint to the right of the current price', async () => {
      const liquidityDelta = 1000;
      const bottomTick = tickSpacing;
      const topTick = tickSpacing * 2;

      const liquidityBefore = await pool.liquidity();

      const b0 = await token0.balanceOf(pool);
      const b1 = await token1.balanceOf(pool);

      await mint(wallet.address, bottomTick, topTick, liquidityDelta);

      const liquidityAfter = await pool.liquidity();
      expect(liquidityAfter).to.be.gte(liquidityBefore);

      expect((await token0.balanceOf(pool)) - b0).to.eq(3);
      expect((await token1.balanceOf(pool)) - b1).to.eq(0);
    });

    it('mint to the left of the current price', async () => {
      const liquidityDelta = 1000;
      const bottomTick = -tickSpacing * 2;
      const topTick = -tickSpacing;

      const liquidityBefore = await pool.liquidity();

      const b0 = await token0.balanceOf(pool);
      const b1 = await token1.balanceOf(pool);

      await mint(wallet.address, bottomTick, topTick, liquidityDelta);

      const liquidityAfter = await pool.liquidity();
      expect(liquidityAfter).to.be.gte(liquidityBefore);

      expect((await token0.balanceOf(pool)) - b0).to.eq(0);
      expect((await token1.balanceOf(pool)) - b1).to.eq(3);
    });

    it('mint within the current price', async () => {
      const liquidityDelta = 1000;
      const bottomTick = -tickSpacing;
      const topTick = tickSpacing;

      const liquidityBefore = await pool.liquidity();

      const b0 = await token0.balanceOf(pool);
      const b1 = await token1.balanceOf(pool);

      await mint(wallet.address, bottomTick, topTick, liquidityDelta);

      const liquidityAfter = await pool.liquidity();
      expect(liquidityAfter).to.be.gte(liquidityBefore);

      expect((await token0.balanceOf(pool)) - b0).to.eq(3);
      expect((await token1.balanceOf(pool)) - b1).to.eq(3);
    });

    it('cannot remove more than the entire position', async () => {
      const bottomTick = -tickSpacing;
      const topTick = tickSpacing;
      await mint(wallet.address, bottomTick, topTick, expandTo18Decimals(1000));
      await expect(pool.burn(bottomTick, topTick, expandTo18Decimals(1001), '0x')).to.be.revertedWithCustomError(
        pool,
        'liquiditySub'
      );
    });

    it('collect fees within the current price after swap', async () => {
      const liquidityDelta = expandTo18Decimals(100);
      const bottomTick = -tickSpacing * 100;
      const topTick = tickSpacing * 100;

      await mint(wallet.address, bottomTick, topTick, liquidityDelta);

      const liquidityBefore = await pool.liquidity();

      const amount0In = expandTo18Decimals(1);
      await swapExact0For1(amount0In, wallet.address);

      const liquidityAfter = await pool.liquidity();
      expect(liquidityAfter, 'k increases').to.be.gte(liquidityBefore);

      const token0BalanceBeforePool = await token0.balanceOf(pool);
      const token1BalanceBeforePool = await token1.balanceOf(pool);
      const token0BalanceBeforeWallet = await token0.balanceOf(wallet.address);
      const token1BalanceBeforeWallet = await token1.balanceOf(wallet.address);

      await pool.burn(bottomTick, topTick, 0, '0x');
      await pool.collect(wallet.address, bottomTick, topTick, MaxUint128, MaxUint128);

      await pool.burn(bottomTick, topTick, 0, '0x');
      const { amount0: fees0, amount1: fees1 } = await pool.collect.staticCall(
        wallet.address,
        bottomTick,
        topTick,
        MaxUint128,
        MaxUint128
      );
      expect(fees0).to.be.eq(0);
      expect(fees1).to.be.eq(0);

      const token0BalanceAfterWallet = await token0.balanceOf(wallet.address);
      const token1BalanceAfterWallet = await token1.balanceOf(wallet.address);
      const token0BalanceAfterPool = await token0.balanceOf(pool);
      const token1BalanceAfterPool = await token1.balanceOf(pool);

      expect(token0BalanceAfterWallet).to.be.gt(token0BalanceBeforeWallet);
      expect(token1BalanceAfterWallet).to.be.eq(token1BalanceBeforeWallet);

      expect(token0BalanceAfterPool).to.be.lt(token0BalanceBeforePool);
      expect(token1BalanceAfterPool).to.be.eq(token1BalanceBeforePool);
    });
  });

  describe('post-initialize at medium fee', () => {
    describe('k (implicit)', () => {
      it('returns 0 before initialization', async () => {
        expect(await pool.liquidity()).to.eq(0);
      });
      describe('post initialized', () => {
        beforeEach(() => initializeAtZeroTick(pool));

        it('returns initial liquidity', async () => {
          expect(await pool.liquidity()).to.eq(expandTo18Decimals(2));
        });
        it('returns in supply in range', async () => {
          await mint(wallet.address, -tickSpacing, tickSpacing, expandTo18Decimals(3));
          expect(await pool.liquidity()).to.eq(expandTo18Decimals(5));
        });
        it('excludes supply at tick above current tick', async () => {
          await mint(wallet.address, tickSpacing, tickSpacing * 2, expandTo18Decimals(3));
          expect(await pool.liquidity()).to.eq(expandTo18Decimals(2));
        });
        it('excludes supply at tick below current tick', async () => {
          await mint(wallet.address, -tickSpacing * 2, -tickSpacing, expandTo18Decimals(3));
          expect(await pool.liquidity()).to.eq(expandTo18Decimals(2));
        });
        it('updates correctly when exiting range', async () => {
          const kBefore = await pool.liquidity();
          expect(kBefore).to.be.eq(expandTo18Decimals(2));

          // add liquidity at and above current tick
          const liquidityDelta = expandTo18Decimals(1);
          const bottomTick = 0;
          const topTick = tickSpacing;
          await mint(wallet.address, bottomTick, topTick, liquidityDelta);

          // ensure virtual supply has increased appropriately
          const kAfter = await pool.liquidity();
          expect(kAfter).to.be.eq(expandTo18Decimals(3));

          // swap toward the left (just enough for the tick transition function to trigger)
          await swapExact0For1(1, wallet.address);
          const { tick } = await pool.globalState();
          expect(tick).to.be.eq(-1);

          const kAfterSwap = await pool.liquidity();
          expect(kAfterSwap).to.be.eq(expandTo18Decimals(2));
        });
        it('updates correctly when entering range', async () => {
          const kBefore = await pool.liquidity();
          expect(kBefore).to.be.eq(expandTo18Decimals(2));

          // add liquidity below the current tick
          const liquidityDelta = expandTo18Decimals(1);
          const bottomTick = -tickSpacing;
          const topTick = 0;
          await mint(wallet.address, bottomTick, topTick, liquidityDelta);

          // ensure virtual supply hasn't changed
          const kAfter = await pool.liquidity();
          expect(kAfter).to.be.eq(kBefore);

          // swap toward the left (just enough for the tick transition function to trigger)
          await swapExact0For1(1, wallet.address);
          const { tick } = await pool.globalState();
          expect(tick).to.be.eq(-1);

          const kAfterSwap = await pool.liquidity();
          expect(kAfterSwap).to.be.eq(expandTo18Decimals(3));
        });
      });
    });
  });

  describe('limit orders', () => {
    beforeEach('initialize at tick 0', () => initializeAtZeroTick(pool));

    it('limit selling 0 for 1 at tick 0 thru 1', async () => {
      const poolAddress = await pool.getAddress();
      await expect(mint(wallet.address, 0, 120, expandTo18Decimals(1)))
        .to.emit(token0, 'Transfer')
        .withArgs(wallet.address, poolAddress, '5981737760509663');
      // somebody takes the limit order
      await swapExact1For0(expandTo18Decimals(2), other.address);
      await expect(pool.burn(0, 120, expandTo18Decimals(1), '0x'))
        .to.emit(pool, 'Burn')
        .withArgs(wallet.address, 0, 120, expandTo18Decimals(1), 0, '6017734268818165')
        .to.not.emit(token0, 'Transfer')
        .to.not.emit(token1, 'Transfer');
      await expect(pool.collect(wallet.address, 0, 120, MaxUint128, MaxUint128))
        .to.emit(token1, 'Transfer')
        .withArgs(poolAddress, wallet.address, BigInt('6020744641138734'))
        .to.not.emit(token0, 'Transfer');
      expect((await pool.globalState()).tick).to.be.gte(120);
    });
    it('limit selling 1 for 0 at tick 0 thru -1', async () => {
      const poolAddress = await pool.getAddress();
      await expect(mint(wallet.address, -120, 0, expandTo18Decimals(1)))
        .to.emit(token1, 'Transfer')
        .withArgs(wallet.address, poolAddress, '5981737760509663');
      // somebody takes the limit order
      await swapExact0For1(expandTo18Decimals(2), other.address);
      await expect(pool.burn(-120, 0, expandTo18Decimals(1), '0x'))
        .to.emit(pool, 'Burn')
        .withArgs(wallet.address, -120, 0, expandTo18Decimals(1), '6017734268818165', 0)
        .to.not.emit(token0, 'Transfer')
        .to.not.emit(token1, 'Transfer');
      await expect(pool.collect(wallet.address, -120, 0, MaxUint128, MaxUint128))
        .to.emit(token0, 'Transfer')
        .withArgs(poolAddress, wallet.address, BigInt('6020744641138734'));
      expect((await pool.globalState()).tick).to.be.lt(-120);
    });

    describe('fee is on', () => {
      beforeEach(() => pool.setCommunityFee(170));
      it('limit selling 0 for 1 at tick 0 thru 1', async () => {
        const poolAddress = await pool.getAddress();
        await expect(mint(wallet.address, 0, 120, expandTo18Decimals(1)))
          .to.emit(token0, 'Transfer')
          .withArgs(wallet.address, poolAddress, '5981737760509663');
        // somebody takes the limit order
        await swapExact1For0(expandTo18Decimals(2), other.address);
        await expect(pool.burn(0, 120, expandTo18Decimals(1), '0x'))
          .to.emit(pool, 'Burn')
          .withArgs(wallet.address, 0, 120, expandTo18Decimals(1), 0, '6017734268818165')
          .to.not.emit(token0, 'Transfer')
          .to.not.emit(token1, 'Transfer');
        await expect(pool.collect(wallet.address, 0, 120, MaxUint128, MaxUint128))
          .to.emit(token1, 'Transfer')
          .withArgs(poolAddress, wallet.address, BigInt('6017734268818165') + 2498609026072n);
        expect((await pool.globalState()).tick).to.be.gte(120);
      });
      it('limit selling 1 for 0 at tick 0 thru -1', async () => {
        const poolAddress = await pool.getAddress();
        await expect(mint(wallet.address, -120, 0, expandTo18Decimals(1)))
          .to.emit(token1, 'Transfer')
          .withArgs(wallet.address, poolAddress, '5981737760509663');
        // somebody takes the limit order
        await swapExact0For1(expandTo18Decimals(2), other.address);
        await expect(pool.burn(-120, 0, expandTo18Decimals(1), '0x'))
          .to.emit(pool, 'Burn')
          .withArgs(wallet.address, -120, 0, expandTo18Decimals(1),'6017734268818165', 0)
          .to.not.emit(token0, 'Transfer')
          .to.not.emit(token1, 'Transfer');
        await expect(pool.collect(wallet.address, -120, 0, MaxUint128, MaxUint128))
          .to.emit(token0, 'Transfer')
          .withArgs(poolAddress, wallet.address, BigInt('6017734268818165') + 2498609026072n);
        expect((await pool.globalState()).tick).to.be.lt(-120);
      });
    });
  });

  describe('#swaps', () => {
    describe('#swap', async () => {
      it('fails if not initialized', async () => {
        await expect(swapToLowerPrice(encodePriceSqrt(1, 5), other.address)).to.be.revertedWithCustomError(
          pool,
          'notInitialized'
        );
      });
      describe('after initialization', () => {
        beforeEach('initialize the pool at price of 10:1', async () => {
          await pool.initialize(encodePriceSqrt(1, 10));
        });

        describe('swaps without liquidity', async () => {
          it('can swap to max tick', async () => {
            await swapExact1For0(1, wallet.address);
            const tick = (await pool.globalState()).tick;
            expect(tick).to.be.eq(MAX_TICK - 1);
          });

          it('can swap to min tick', async () => {
            await swapExact0For1(1, wallet.address);
            const tick = (await pool.globalState()).tick;
            expect(tick).to.be.eq(MIN_TICK);
          });

          it('can swap through whole price range', async () => {
            await swapExact0For1(1, wallet.address);
            let tick = (await pool.globalState()).tick;
            expect(tick).to.be.eq(MIN_TICK);
            await swapExact1For0(1, wallet.address);
            tick = (await pool.globalState()).tick;
            expect(tick).to.be.eq(MAX_TICK - 1);
            await swapExact0For1(1, wallet.address);
            tick = (await pool.globalState()).tick;
            expect(tick).to.be.eq(MIN_TICK);
          });

          it('can swap to lower price', async () => {
            await swapExact0For1(1, wallet.address, encodePriceSqrt(1, 1000));
            const price = (await pool.globalState()).price;
            expect(price).to.be.eq(encodePriceSqrt(1, 1000));
          });

          it('can swap to higher price', async () => {
            await swapExact1For0(1, wallet.address, encodePriceSqrt(1000, 1));
            const price = (await pool.globalState()).price;
            expect(price).to.be.eq(encodePriceSqrt(1000, 1));
          });
        });

        it('fails if required int256.min', async () => {
          await mint(wallet.address, minTick, maxTick, 3161);
          await expect(
            pool.swap(
              other.address,
              true,
              '-57896044618658097711785492504343953926634992332820282019728792003956564819968',
              0,
              '0x'
            )
          ).to.be.revertedWithCustomError(pool, 'invalidAmountRequired');
        });
      });
    });

    describe('#swapWithPaymentInAdvance', async () => {
      it('fails if not initialized', async () => {
        await expect(swapExact0For1SupportingFee(100, other.address)).to.be.revertedWithCustomError(
          pool,
          'notInitialized'
        );
      });
      describe('after initialization', () => {
        beforeEach('initialize the pool at price of 10:1', async () => {
          await pool.initialize(encodePriceSqrt(1, 10));
          await mint(wallet.address, minTick, maxTick, 3161);
        });

        it('fails if required amount is negative or int256 min', async () => {
          await expect(
            pool.swapWithPaymentInAdvance(other.address, other.address, true, '-1', 0, '0x')
          ).to.be.revertedWithCustomError(pool, 'invalidAmountRequired');
          await expect(
            pool.swapWithPaymentInAdvance(
              other.address,
              other.address,
              true,
              '-57896044618658097711785492504343953926634992332820282019728792003956564819968',
              0,
              '0x'
            )
          ).to.be.revertedWithCustomError(pool, 'invalidAmountRequired');
        });

        it('fails if required 0 amount', async () => {
          await expect(swapExact0For1SupportingFee(0, other.address)).to.be.revertedWithCustomError(
            pool,
            'insufficientInputAmount'
          );
        });

        it('fails if required uint128 max amount', async () => {
          await expect(swapExact0For1SupportingFee(2n ** 128n - 1n, other.address)).to.be.revertedWithoutReason();
        });

        it('fails if required int256 max amount', async () => {
          await expect(swapExact0For1SupportingFee(2n ** 255n - 1n, other.address)).to.be.revertedWith(
            'underflow balance sender'
          );
        });

        it('fails if required min256 amount', async () => {
          await expect(
            pool.swapWithPaymentInAdvance(
              other.address,
              other.address,
              true,
              '-57896044618658097711785492504343953926634992332820282019728792003956564819968',
              0,
              '0x'
            )
          ).to.be.revertedWithCustomError(pool, 'invalidAmountRequired');
        });

        it('pass correct amounts to callback', async () => {
          await expect(swapExact0For1SupportingFee(expandTo18Decimals(1), wallet.address))
            .to.emit(swapTarget, 'SwapCallback')
            .withArgs(expandTo18Decimals(1), 0);
          await expect(swapExact1For0SupportingFee(expandTo18Decimals(1), wallet.address))
            .to.emit(swapTarget, 'SwapCallback')
            .withArgs(0, expandTo18Decimals(1));
        });
      });
    });
  });

  describe('#collect', () => {
    beforeEach(async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
    });

    afterEach('check reserves', async () => {
      const reserves = await pool.getReserves();
      const balances = [await token0.balanceOf(pool), await token1.balanceOf(pool)];

      expect(reserves[0]).to.be.eq(balances[0]);
      expect(reserves[1]).to.be.eq(balances[1]);
    });

    it('works with multiple LPs', async () => {
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
      await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, expandTo18Decimals(2));

      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      // poke positions
      await pool.burn(minTick, maxTick, 0, '0x');
      await pool.burn(minTick + tickSpacing, maxTick - tickSpacing, 0, '0x');

      const { fees0: fees0Position0 } = await pool.positions(
        await getPositionKey(wallet.address, minTick, maxTick, pool)
      );
      const { fees0: fees0Position1 } = await pool.positions(
        await getPositionKey(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, pool)
      );

      expect(fees0Position0).to.be.eq('166666666666666');
      expect(fees0Position1).to.be.eq('333333333333333');
    });

    it('collect part of fees', async () => {
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));

      await swapExact0For1(expandTo18Decimals(1), wallet.address);

      await swapExact1For0(expandTo18Decimals(1), wallet.address);

      await pool.burn(minTick, maxTick, 0, '0x');

      const { fees0: fees0Position0before, fees1: fees0Position1before } = await pool.positions(
        await getPositionKey(wallet.address, minTick, maxTick, pool)
      );

      expect(fees0Position0before).to.eq('499999999999999');
      expect(fees0Position1before).to.eq('499999999999999');

      // collect the fees
      await pool.collect(wallet.address, minTick, maxTick, 1000, 1000);

      const { fees0: fees0Position0, fees1: fees0Position1 } = await pool.positions(
        await getPositionKey(wallet.address, minTick, maxTick, pool)
      );

      expect(fees0Position0).to.be.eq('499999999998999');
      expect(fees0Position1).to.be.eq('499999999998999');
    });

    it('emits event', async () => {
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));

      await swapExact0For1(expandTo18Decimals(1), wallet.address);

      await swapExact1For0(expandTo18Decimals(1), wallet.address);

      await pool.burn(minTick, maxTick, 0, '0x');

      await expect(pool.collect(wallet.address, minTick, maxTick, 1000, 1000))
        .to.emit(pool, 'Collect')
        .withArgs(wallet.address, wallet.address, minTick, maxTick, 1000, 1000);
    });

    it('do not emit event if 0 collected', async () => {
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));

      await expect(pool.collect(wallet.address, minTick, maxTick, 0, 0)).to.not.emit(pool, 'Collect');
    });

    it('works with multiple LPs after tickSpacing increase', async () => {
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
      await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, expandTo18Decimals(2));

      await swapExact0For1(expandTo18Decimals(1), wallet.address);

      await pool.setTickSpacing(200);
      // poke positions
      await pool.burn(minTick, maxTick, 0, '0x');
      await pool.burn(minTick + tickSpacing, maxTick - tickSpacing, 0, '0x');

      const { fees0: fees0Position0 } = await pool.positions(
        await getPositionKey(wallet.address, minTick, maxTick, pool)
      );
      const { fees0: fees0Position1 } = await pool.positions(
        await getPositionKey(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, pool)
      );

      expect(fees0Position0).to.be.eq('166666666666666');
      expect(fees0Position1).to.be.eq('333333333333333');
    });

    it('works with multiple LPs after tickSpacing decrease', async () => {
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
      await mint(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, expandTo18Decimals(2));

      await pool.setTickSpacing(1);

      await swapExact0For1(expandTo18Decimals(1), wallet.address);

      // poke positions
      await pool.burn(minTick, maxTick, 0, '0x');
      await pool.burn(minTick + tickSpacing, maxTick - tickSpacing, 0, '0x');

      const { fees0: fees0Position0 } = await pool.positions(
        await getPositionKey(wallet.address, minTick, maxTick, pool)
      );
      const { fees0: fees0Position1 } = await pool.positions(
        await getPositionKey(wallet.address, minTick + tickSpacing, maxTick - tickSpacing, pool)
      );

      expect(fees0Position0).to.be.eq('166666666666666');
      expect(fees0Position1).to.be.eq('333333333333333');
    });

    it('a donation made while no liquidity is active goes to the liquidity the next swap ends in', async () => {
      await mint(wallet.address, 60, 120, expandTo18Decimals(1));
      const reserves = await pool.getReserves();

      await token0.transfer(pool, expandTo18Decimals(1));
      await expect(pool.burn(60, 120, 0, '0x')).to.not.emit(pool, 'ExcessTokens');
      expect(await pool.getReserves()).to.deep.eq(reserves);

      // the swap moves the price before syncing reserves, so the liquidity it ends in gets the donation
      await expect(swapToHigherPrice(encodePriceSqrt(1009, 1000), wallet.address))
        .to.emit(pool, 'ExcessTokens')
        .withArgs(expandTo18Decimals(1), 0);
      await pool.burn(60, 120, 0, '0x');
      const { fees0 } = await pool.positions(await getPositionKey(wallet.address, 60, 120, pool));
      expect(fees0).to.eq(expandTo18Decimals(1));
    });

    it('works with zero fee', async () => {
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
      await pool.setFee(0);
      await swap0ForExact1(expandTo18Decimals(1), other.address);
      await pool.burn(minTick, maxTick, 0, '0x');
      const { fees0: fee0, fees1: fee1 } = await pool.positions(
        await getPositionKey(wallet.address, minTick, maxTick, pool)
      );
      expect(fee0).to.be.eq(0);
      expect(fee1).to.be.eq(0);
    });

    it('works with uint16.max fee', async () => {
      let amount = expandTo18Decimals(1);
      await mint(wallet.address, minTick, maxTick, amount);
      await pool.setFee(65535);
      await swapExact1For0(amount, other.address);
      await pool.burn(minTick, maxTick, 0, '0x');
      const { fees0: fee0, fees1: fee1 } = await pool.positions(
        await getPositionKey(wallet.address, minTick, maxTick, pool)
      );
      expect(fee0).to.be.eq(0);
      expect(fee1).to.be.eq((amount * 65535n) / 1000000n - 1n);
    });

    describe('works across large increases', () => {
      beforeEach(async () => {
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
      });

      // type(uint128).max * 2**128 / 1e18
      // https://www.wolframalpha.com/input/?i=%282**128+-+1%29+*+2**128+%2F+1e18
      const magicNumber = BigInt('115792089237316195423570985008687907852929702298719625575994');

      it('works just before the cap binds', async () => {
        await pool.setTotalFeeGrowth0Token(magicNumber);
        await pool.burn(minTick, maxTick, 0, '0x');

        const { fees0, fees1 } = await pool.positions(await getPositionKey(wallet.address, minTick, maxTick, pool));

        expect(fees0).to.be.eq(MaxUint128 - 1n);
        expect(fees1).to.be.eq(0);
      });

      it('works just after the cap binds', async () => {
        await pool.setTotalFeeGrowth0Token(magicNumber + 1n);
        await pool.burn(minTick, maxTick, 0, '0x');

        const { fees0, fees1 } = await pool.positions(await getPositionKey(wallet.address, minTick, maxTick, pool));

        expect(fees0).to.be.eq(MaxUint128);
        expect(fees1).to.be.eq(0);
      });

      it('works well after the cap binds', async () => {
        await pool.setTotalFeeGrowth0Token(MaxUint256);
        await pool.burn(minTick, maxTick, 0, '0x');

        const { fees0, fees1 } = await pool.positions(await getPositionKey(wallet.address, minTick, maxTick, pool));

        expect(fees0).to.be.eq(MaxUint128);
        expect(fees1).to.be.eq(0);
      });
    });

    describe('works across overflow boundaries', () => {
      beforeEach(async () => {
        await pool.setTotalFeeGrowth0Token(MaxUint256);
        await pool.setTotalFeeGrowth1Token(MaxUint256);
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(10));
      });

      it('token0', async () => {
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq('499999999999999');
        expect(amount1).to.be.eq(0);
      });

      it('unexpected donation', async () => {
        await token1.transfer(pool, expandTo18Decimals(1));
        await token0.transfer(pool, expandTo18Decimals(2));
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq('1999999999999999999');
        expect(amount1).to.be.eq('999999999999999999');
      });
      it('token0 with unexpected donation before burn', async () => {
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await token0.transfer(pool, expandTo18Decimals(1));
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq('1000499999999999999');
        expect(amount1).to.be.eq(0);
      });
      it('token0 with unexpected donation before swap', async () => {
        await token0.transfer(pool, expandTo18Decimals(1));
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq('1000499999999999999');
        expect(amount1).to.be.eq(0);
      });
      it('token1', async () => {
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq(0);
        expect(amount1).to.be.eq('499999999999999');
      });
      it('token1 with unexpected donation before burn', async () => {
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
        await token1.transfer(pool, expandTo18Decimals(1));
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq(0);
        expect(amount1).to.be.eq('1000499999999999999');
      });
      it('token1 with unexpected donation before swap', async () => {
        await token1.transfer(pool, expandTo18Decimals(1));
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq(0);
        expect(amount1).to.be.eq('1000499999999999999');
      });
      it('token0 and token1', async () => {
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq('499999999999999');
        expect(amount1).to.be.eq('499999999999999');
      });
      it('token0 and token1 with unexpected donation before burn', async () => {
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
        await token1.transfer(pool, expandTo18Decimals(1));
        await token0.transfer(pool, expandTo18Decimals(2));
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq('2000499999999999999');
        expect(amount1).to.be.eq('1000499999999999999');
      });
      it('token0 and token1 with unexpected donation before swaps', async () => {
        await token1.transfer(pool, expandTo18Decimals(1));
        await token0.transfer(pool, expandTo18Decimals(2));
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
        await pool.burn(minTick, maxTick, 0, '0x');
        const { amount0, amount1 } = await pool.collect.staticCall(
          wallet.address,
          minTick,
          maxTick,
          MaxUint128,
          MaxUint128
        );
        expect(amount0).to.be.eq('2000499999999999999');
        expect(amount1).to.be.eq('1000499999999999999');
      });
    });
  });

  describe('#communityFee', () => {
    const liquidityAmount = expandTo18Decimals(1000);

    beforeEach(async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, liquidityAmount);
    });

    async function swapAndGetFeesOwed({
      amount,
      zeroToOne,
      poke,
      supportingFee,
    }: {
      amount: bigint;
      zeroToOne: boolean;
      poke: boolean;
      supportingFee?: boolean;
    }) {
      if (supportingFee) {
        await (zeroToOne
          ? swapExact0For1SupportingFee(amount, wallet.address)
          : swapExact1For0SupportingFee(amount, wallet.address));
      } else {
        await (zeroToOne ? swapExact0For1(amount, wallet.address) : swapExact1For0(amount, wallet.address));
      }

      if (poke) await pool.burn(minTick, maxTick, 0, '0x');

      const { amount0: fees0, amount1: fees1 } = await pool.collect.staticCall(
        wallet.address,
        minTick,
        maxTick,
        MaxUint128,
        MaxUint128
      );

      return { token0Fees: fees0, token1Fees: fees1 };
    }

    it('swap fees accumulate as expected (0 for 1)', async () => {
      let token0Fees;
      let token1Fees;
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
      }));
      expect(token0Fees).to.eq('499999999999999');
      expect(token1Fees).to.eq(0);
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
      }));
      expect(token0Fees).to.eq('999999999999998');
      expect(token1Fees).to.eq(0);
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
      }));
      expect(token0Fees).to.eq('1499999999999997');
      expect(token1Fees).to.eq(0);
    });

    it('swap fees accumulate as expected (0 for 1), supporting fee on transfer', async () => {
      let token0Fees;
      let token1Fees;
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq('499999999999999');
      expect(token1Fees).to.eq(0);
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq('999999999999998');
      expect(token1Fees).to.eq(0);
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq('1499999999999997');
      expect(token1Fees).to.eq(0);
    });

    it('swap fees accumulate as expected (0 for 1), supporting fee on transfer community on', async () => {
      await pool.setCommunityFee(170);
      let token0Fees;
      let token1Fees;
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq('414999999999999');
      expect(token1Fees).to.eq(0);
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq('829999999999998');
      expect(token1Fees).to.eq(0);
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq('1244999999999997');
      expect(token1Fees).to.eq(0);
    });

    it('swap fees accumulate as expected (1 for 0)', async () => {
      let token0Fees;
      let token1Fees;
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('499999999999999');
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('999999999999998');
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('1499999999999997');
    });

    it('swap fees accumulate as expected (1 for 0) supporting fee on transfer', async () => {
      let token0Fees;
      let token1Fees;
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('499999999999999');
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('999999999999998');
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('1499999999999997');
    });

    it('swap fees accumulate as expected (1 for 0) supporting fee on transfer community on', async () => {
      await pool.setCommunityFee(170);
      let token0Fees;
      let token1Fees;
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('414999999999999');
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('829999999999998');
      ({ token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: false,
        poke: true,
        supportingFee: true,
      }));
      expect(token0Fees).to.eq(0);
      expect(token1Fees).to.eq('1244999999999997');
    });

    it('fees collected after two swaps with fee turned on in middle are fees from last swap (not confiscatory)', async () => {
      await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: false,
      });

      await pool.setCommunityFee(170);

      const { token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
      });

      expect(token0Fees).to.eq('914999999999999');
      expect(token1Fees).to.eq(0);
    });

    it('fees collected by lp after two swaps with intermediate withdrawal', async () => {
      await pool.setCommunityFee(170);

      const { token0Fees, token1Fees } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: true,
      });

      expect(token0Fees).to.eq('414999999999999');
      expect(token1Fees).to.eq(0);

      // collect the fees
      await pool.collect(wallet.address, minTick, maxTick, MaxUint128, MaxUint128);

      const { token0Fees: token0FeesNext, token1Fees: token1FeesNext } = await swapAndGetFeesOwed({
        amount: expandTo18Decimals(1),
        zeroToOne: true,
        poke: false,
      });

      expect(token0FeesNext).to.eq(0);
      expect(token1FeesNext).to.eq(0);

      expect(await pool.getCommunityFeePending()).to.deep.eq([170000000000000n, 0n]);

      await pool.burn(minTick, maxTick, 0, '0x'); // poke to update fees
      await expect(pool.collect(wallet.address, minTick, maxTick, MaxUint128, MaxUint128))
        .to.emit(token0, 'Transfer')
        .withArgs(await pool.getAddress(), wallet.address, '414999999999999');

      // collecting by LPs does not touch the community fee
      expect(await pool.getCommunityFeePending()).to.deep.eq([170000000000000n, 0n]);
    });

    it('community fee pending increases after swap', async () => {
      await pool.setCommunityFee(170);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);

      // 17% of the 0.05% fee on the input, in the input token only
      const communityFee = 85000000000000n;
      async function checkFees(swap: SwapFunction, zto: boolean, label: string) {
        const before = await pool.getCommunityFeePending();
        await swap(expandTo18Decimals(1), wallet.address);
        const after = await pool.getCommunityFeePending();
        const expected = zto ? [communityFee, 0n] : [0n, communityFee];
        expect([after[0] - before[0], after[1] - before[1]], label).to.deep.eq(expected);
      }

      await checkFees(swapExact0For1, true, 'exactIn 0 -> 1');
      await checkFees(swapExact1For0, false, 'exactIn 1 -> 0');
      await checkFees(swapExact0For1SupportingFee, true, 'payment in advance 0 -> 1');
      await checkFees(swapExact1For0SupportingFee, false, 'payment in advance 1 -> 0');

      // nothing is sent until the vault claims
      expect([await token0.balanceOf(vaultAddress), await token1.balanceOf(vaultAddress)]).to.deep.eq([0n, 0n]);
    });

    describe('#claimCommunityFee', () => {
      let vault: any;

      beforeEach(async () => {
        vault = await ethers.getContractAt('AlgebraCommunityVault', vaultAddress);
        await pool.setCommunityFee(170);
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
      });

      it('can only be called by the community vault', async () => {
        await expect(pool.claimCommunityFee()).to.be.revertedWithCustomError(pool, 'notAllowed');
        await expect(pool.connect(other).claimCommunityFee()).to.be.revertedWithCustomError(pool, 'notAllowed');
      });

      it('sends the pending fees to the vault and keeps the reserves equal to the balances', async () => {
        const [pending0, pending1] = await pool.getCommunityFeePending();
        expect(pending0).to.be.gt(0);
        expect(pending1).to.be.gt(0);
        const [reserve0, reserve1] = await pool.getReserves();

        // anyone can make the vault claim
        await expect(vault.connect(other).claimCommunityFees([pool]))
          .to.emit(pool, 'CommunityFeeTransfer')
          .withArgs(vaultAddress, pending0, pending1);

        expect(await pool.getCommunityFeePending()).to.deep.eq([0n, 0n]);
        expect(await token0.balanceOf(vaultAddress)).to.eq(pending0);
        expect(await token1.balanceOf(vaultAddress)).to.eq(pending1);
        expect(await pool.getReserves()).to.deep.eq([reserve0 - pending0, reserve1 - pending1]);
        expect(await token0.balanceOf(pool)).to.eq(reserve0 - pending0);
        expect(await token1.balanceOf(pool)).to.eq(reserve1 - pending1);
      });

      it('does nothing without pending fees', async () => {
        await vault.claimCommunityFees([pool]);
        const balances = [await token0.balanceOf(vaultAddress), await token1.balanceOf(vaultAddress)];
        const reserves = await pool.getReserves();

        await expect(vault.claimCommunityFees([pool])).to.not.emit(pool, 'CommunityFeeTransfer');

        expect([await token0.balanceOf(vaultAddress), await token1.balanceOf(vaultAddress)]).to.deep.eq(balances);
        expect(await pool.getReserves()).to.deep.eq(reserves);
      });

      it('does not change the fees of liquidity providers', async () => {
        const growth = [await pool.totalFeeGrowth0Token(), await pool.totalFeeGrowth1Token()];
        await vault.claimCommunityFees([pool]);
        expect([await pool.totalFeeGrowth0Token(), await pool.totalFeeGrowth1Token()]).to.deep.eq(growth);

        // the position can still collect everything it earned
        await pool.burn(minTick, maxTick, 0, '0x');
        const [, , , tokensOwed0, tokensOwed1] = await pool.positions(await getPositionKey(wallet.address, minTick, maxTick, pool));
        await expect(pool.collect(wallet.address, minTick, maxTick, MaxUint128, MaxUint128))
          .to.emit(pool, 'Collect')
          .withArgs(wallet.address, wallet.address, minTick, maxTick, tokensOwed0, tokensOwed1);
      });

      it('the new vault claims the fees accumulated before the vault change', async () => {
        const [pending0, pending1] = await pool.getCommunityFeePending();
        await pool.setCommunityVault(other.address);

        await expect(vault.claimCommunityFees([pool])).to.be.revertedWithCustomError(pool, 'notAllowed');
        expect(await pool.connect(other).claimCommunityFee.staticCall()).to.deep.eq([pending0, pending1]);
        await expect(pool.connect(other).claimCommunityFee())
          .to.emit(pool, 'CommunityFeeTransfer')
          .withArgs(other.address, pending0, pending1);
      });

      it('sends a fee pending in one token only', async () => {
        for (const zeroToOne of [true, false]) {
          const label = zeroToOne ? 'token0' : 'token1';
          await vault.claimCommunityFees([pool]);
          await (zeroToOne ? swapExact0For1 : swapExact1For0)(expandTo18Decimals(1), wallet.address);
          const [pending0, pending1] = await pool.getCommunityFeePending();
          const [feeToken, otherToken, fee] = zeroToOne ? [token0, token1, pending0] : [token1, token0, pending1];
          expect(fee, label).to.be.gt(0);
          expect(zeroToOne ? pending1 : pending0, label).to.eq(0);

          const tx = await vault.claimCommunityFees([pool]);
          await expect(tx).to.emit(pool, 'CommunityFeeTransfer').withArgs(vaultAddress, pending0, pending1);
          await expect(tx).to.changeTokenBalances(feeToken, [vault, pool], [fee, -fee]);
          await expect(tx).to.not.emit(otherToken, 'Transfer');
        }
      });

      it('sends only the pending fees and leaves an excess on the balance in the pool', async () => {
        const [pending0, pending1] = await pool.getCommunityFeePending();
        const [reserve0, reserve1] = await pool.getReserves();
        await token0.transfer(pool, 1000);
        await token1.transfer(pool, 1000);

        await vault.claimCommunityFees([pool]);

        expect(await token0.balanceOf(vaultAddress)).to.eq(pending0);
        expect(await token1.balanceOf(vaultAddress)).to.eq(pending1);
        expect(await pool.getReserves()).to.deep.eq([reserve0 - pending0, reserve1 - pending1]);
        expect(await token0.balanceOf(pool)).to.eq(reserve0 - pending0 + 1000n);
        expect(await token1.balanceOf(pool)).to.eq(reserve1 - pending1 + 1000n);
      });

      it('fees stay pending while there is no vault', async () => {
        const pending = await pool.getCommunityFeePending();
        await pool.setCommunityVault(ZeroAddress);

        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        expect(await pool.getCommunityFeePending()).to.deep.eq(pending);

        await pool.setCommunityVault(vaultAddress);
        await vault.claimCommunityFees([pool]);
        expect([await token0.balanceOf(vaultAddress), await token1.balanceOf(vaultAddress)]).to.deep.eq(pending);
      });
    });
  });

  describe('#tickSpacing', () => {
    describe('post initialize', () => {
      beforeEach('initialize pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
      });
      it('mint can only be called for multiples of 60', async () => {
        await expect(mint(wallet.address, -61, 0, 1)).to.be.revertedWithCustomError(pool, 'tickIsNotSpaced');
        await expect(mint(wallet.address, 0, 6, 1)).to.be.revertedWithCustomError(pool, 'tickIsNotSpaced');
      });
      it('mint can be called with multiples of 60', async () => {
        await mint(wallet.address, 60, 120, 1);
        await mint(wallet.address, -240, -180, 1);
      });
      it('mint after tickSpacing increase', async () => {
        await mint(wallet.address, 60, 120, 1);
        await pool.setTickSpacing(200);
        await mint(wallet.address, -2200, -1600, 1);
      });
      it('mint after tickSpacing decrease', async () => {
        await mint(wallet.address, 60, 120, 1);
        await pool.setTickSpacing(13);
        await mint(wallet.address, -260, -130, 1);
      });
      it('a position off the new spacing cannot be topped up', async () => {
        await mint(wallet.address, 60, 120, 1);
        await pool.setTickSpacing(200);
        await expect(mint(wallet.address, 60, 120, 1)).to.be.revertedWithCustomError(pool, 'tickIsNotSpaced');
      });
      it('swapping across gaps works in 1 for 0 direction', async () => {
        const liquidityAmount = expandTo18Decimals(1) / 4n;
        await mint(wallet.address, 120000, 121200, liquidityAmount);
        await swapExact1For0(expandTo18Decimals(1), wallet.address);
        await expect(pool.burn(120000, 121200, liquidityAmount, '0x'))
          .to.emit(pool, 'Burn')
          .withArgs(wallet.address, 120000, 121200, liquidityAmount, '30012388425661', '999499999999999999')
          .to.not.emit(token0, 'Transfer')
          .to.not.emit(token1, 'Transfer');
        expect((await pool.globalState()).tick).to.eq(120197);
      });
      it('swapping across gaps works in 0 for 1 direction', async () => {
        const liquidityAmount = expandTo18Decimals(1) / 4n;
        await mint(wallet.address, -121200, -120000, liquidityAmount);
        await swapExact0For1(expandTo18Decimals(1), wallet.address);
        await expect(pool.burn(-121200, -120000, liquidityAmount, '0x'))
          .to.emit(pool, 'Burn')
          .withArgs(wallet.address, -121200, -120000, liquidityAmount, '999499999999999999', '30012388425661')
          .to.not.emit(token0, 'Transfer')
          .to.not.emit(token1, 'Transfer');
        expect((await pool.globalState()).tick).to.eq(-120198);
      });
    });
  });

  it('tickMath handles tick overflow', async () => {
    const sqrtTickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
    await expect(sqrtTickMath.getSqrtRatioAtTick(887273)).to.be.revertedWithCustomError(sqrtTickMath, 'tickOutOfRange');
    await expect(sqrtTickMath.getSqrtRatioAtTick(-887273)).to.be.revertedWithCustomError(
      sqrtTickMath,
      'tickOutOfRange'
    );
  });

  it('tick transition cannot run twice if zero for one swap ends at fractional price just below tick', async () => {
    const sqrtTickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
    const PriceMovementMath = (await (
      await ethers.getContractFactory('PriceMovementMathTest')
    ).deploy()) as any as PriceMovementMathTest;
    const p0 = (await sqrtTickMath.getSqrtRatioAtTick(-24081)) + 1n;
    // initialize at a price of ~0.3 token1/token0
    // meaning if you swap in 2 token0, you should end up getting 0 token1
    await pool.initialize(p0);
    expect(await pool.liquidity(), 'current pool liquidity is 1').to.eq(0);
    expect((await pool.globalState()).tick, 'pool tick is -24081').to.eq(-24081);
    await pool.setTickSpacing(1);

    // add a bunch of liquidity around current price
    const liquidity = expandTo18Decimals(1000);
    await mint(wallet.address, -24082, -24080, liquidity);
    expect(await pool.liquidity(), 'current pool liquidity is now liquidity + 1').to.eq(liquidity);

    await mint(wallet.address, -24082, -24081, liquidity);
    expect(await pool.liquidity(), 'current pool liquidity is still liquidity + 1').to.eq(liquidity);

    // check the math works out to moving the price down 1, sending no amount out, and having some amount remaining
    {
      const { feeAmount, amountIn, amountOut, sqrtQ } = await PriceMovementMath.movePriceTowardsTarget(
        p0,
        p0 - 1n,
        liquidity,
        3,
        FeeAmount.MEDIUM
      );
      expect(sqrtQ, 'price moves').to.eq(p0 - 1n);
      expect(feeAmount, 'fee amount is 1').to.eq(1);
      expect(amountIn, 'amount in is 1').to.eq(1);
      expect(amountOut, 'zero amount out').to.eq(0);
    }

    // swap 2 amount in, should get 0 amount out
    await expect(swapExact0For1(3, wallet.address))
      .to.emit(token0, 'Transfer')
      .withArgs(wallet.address, await pool.getAddress(), 3)
      .to.not.emit(token1, 'Transfer');

    const { tick, price } = await pool.globalState();

    expect(tick, 'pool is at the next tick').to.eq(-24082);
    expect(price, 'pool price is still on the p0 boundary').to.eq(p0 - 1n);
    expect(await pool.liquidity(), 'pool has run tick transition and liquidity changed').to.eq(liquidity * 2n);
  });

  describe('#Position', async () => {

    it('correctly handle underflow innerFeeGrowth', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, -887220, 887220, initializeLiquidityAmount);
      await mint(wallet.address, -120, -60, 1000n * initializeLiquidityAmount);
      await swapExact0For1(10n**18n, wallet.address);
      await mint(wallet.address, -240, -60, initializeLiquidityAmount);
      let result = await pool.positions(await getPositionKey(wallet.address, -240, -60, pool));
      expect(result.innerFeeGrowth0Token).to.be.gt(2n**255n).and.lt(2n**256n)
      let { amount0} = await pool.collect.staticCall(wallet.address, -240, -60, MaxUint128, MaxUint128);
      expect(amount0).to.be.eq(0)
    });

    it('correctly update ticks feeGrowth on mint', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, -887220, 887220, initializeLiquidityAmount);
      await swapExact0For1(10n**18n, wallet.address);
      await swapExact1For0(10n**18n, wallet.address);
      await mint(wallet.address, -240, -60, initializeLiquidityAmount);
      await mint(wallet.address, -240, 6000, initializeLiquidityAmount);
      // a tick initialized below the price takes all the fee growth so far as its outer one, one above it takes none
      const growth = [await pool.totalFeeGrowth0Token(), await pool.totalFeeGrowth1Token()]
      expect(growth[0]).to.be.gt(0)
      for (const tick of [-60, -240]) {
        const { outerFeeGrowth0Token, outerFeeGrowth1Token } = await pool.ticks(tick)
        expect([outerFeeGrowth0Token, outerFeeGrowth1Token], `tick ${tick}`).to.deep.eq(growth)
      }
      expect((await pool.ticks(6000)).outerFeeGrowth0Token).to.be.eq(0)
    });
  });

  describe('#getSwapFee', async () => {
    const swapFee = (sender: string) => pool.getSwapFee(sender, sender, true, 1000, MIN_SQRT_RATIO + 1n, false, '0x');

    it('returns the pool fee without plugin', async () => {
      await pool.setFee(150);
      expect(await swapFee(wallet.address)).to.be.eq(150);
    });

    describe('with plugin', () => {
      let poolPlugin: MockPoolPlugin;
      beforeEach('connect plugin', async () => {
        await pool.setFee(150);
        const MockPoolPluginFactory = await ethers.getContractFactory('MockPoolPlugin');
        poolPlugin = (await MockPoolPluginFactory.deploy(await pool.getAddress())) as any as MockPoolPlugin;
        await pool.setPlugin(poolPlugin);
        await poolPlugin.setDynamicFee(4000);
      });

      it('returns the dynamic fee when enabled', async () => {
        await pool.setPluginConfig(255);
        expect(await swapFee(wallet.address)).to.be.eq(4000);
        await poolPlugin.setDynamicFee(0);
        expect(await swapFee(wallet.address)).to.be.eq(0);
      });

      it('returns the pool fee with the dynamic fee disabled', async () => {
        await pool.setPluginConfig(127);
        expect(await swapFee(wallet.address)).to.be.eq(150);
      });

      it('returns the pool fee for swaps by the plugin', async () => {
        await pool.setPluginConfig(255);
        expect(await swapFee(await poolPlugin.getAddress())).to.be.eq(150);
      });

      it('passes the swap parameters to the plugin unchanged', async () => {
        const swapFeePlugin = await (await ethers.getContractFactory('MockSwapFeePlugin')).deploy();
        await pool.setPlugin(swapFeePlugin);
        await pool.setPluginConfig(255);
        // every argument differs from the others, so a swapped or dropped one changes the hash
        const params = [wallet.address, other.address, false, -12345n, MAX_SQRT_RATIO - 1n, true, '0xabcdef'] as const;
        const encoded = AbiCoder.defaultAbiCoder().encode(
          ['address', 'address', 'bool', 'int256', 'uint160', 'bool', 'bytes'],
          params
        );
        expect(await pool.getSwapFee(...params)).to.be.eq(BigInt(keccak256(encoded)) % 1_000_000n);
      });

      it('reverts if the plugin returns the fee of 100% or more', async () => {
        await pool.setPluginConfig(255);
        await poolPlugin.setDynamicFee(1e6 - 1);
        expect(await swapFee(wallet.address)).to.be.eq(1e6 - 1);
        await poolPlugin.setDynamicFee(1e6);
        await expect(swapFee(wallet.address)).to.be.revertedWithCustomError(pool, 'invalidOverrideFee');
      });

      it('reverts if the plugin does not return the fee', async () => {
        await pool.setPlugin(other.address);
        await pool.setPluginConfig(255);
        await expect(swapFee(wallet.address)).to.be.revertedWithoutReason();
      });
    });
  });

  describe('#flash', () => {
    it('fails if not initialized', async () => {
      await expect(flash(100, 200, other.address)).to.be.revertedWithCustomError(pool, 'transferFailed');
      await expect(flash(100, 0, other.address)).to.be.revertedWithCustomError(pool, 'transferFailed');
      await expect(flash(0, 200, other.address)).to.be.revertedWithCustomError(pool, 'transferFailed');
    });
    it('fails if no liquidity and reserves', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await expect(flash(100, 200, other.address)).to.be.revertedWithCustomError(pool, 'transferFailed');
      await expect(flash(100, 0, other.address)).to.be.revertedWithCustomError(pool, 'transferFailed');
      await expect(flash(0, 200, other.address)).to.be.revertedWithCustomError(pool, 'transferFailed');
    });
    it('works with zero liquidity', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      const tickSpacing = await pool.tickSpacing();
      await mint(wallet.address, -tickSpacing, tickSpacing, initializeLiquidityAmount);
      await swapExact0For1(initializeLiquidityAmount * 10000n, wallet.address);
      expect(await pool.liquidity()).to.be.eq(0);
      await expect(flash(100, 0, other.address))
        .to.emit(token0, 'Transfer')
        .withArgs(await pool.getAddress(), other.address, 100);
      await expect(flash(100, 100, other.address)).to.be.revertedWithCustomError(pool, 'transferFailed');
    });

    for (const token of [0, 1]) {
      it(`community fee in token${token} accumulates beyond uint104 and is claimed in full`, async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await pool.setCommunityFee(1000);
        const LARGE_FEE = 2n ** 104n;

        await token0.approve(swapTarget, MaxUint256);
        await token1.approve(swapTarget, MaxUint256);

        await flash(0, 0, wallet.address, 1, 1);
        await flash(0, 0, wallet.address, token == 0 ? LARGE_FEE : 0n, token == 1 ? LARGE_FEE : 0n);
        await flash(0, 0, wallet.address, 1, 1);

        const expected = token == 0 ? [LARGE_FEE + 2n, 2n] : [2n, LARGE_FEE + 2n];
        const [pending0, pending1] = await pool.getCommunityFeePending();
        expect([pending0, pending1]).to.deep.eq(expected);
        expect(await pool.getReserves()).to.deep.eq(expected);

        const vault = await ethers.getContractAt('AlgebraCommunityVault', vaultAddress);
        await vault.claimCommunityFees([pool]);
        expect(await pool.getReserves()).to.deep.eq([0n, 0n]);
        expect(await token0.balanceOf(vaultAddress)).to.eq(expected[0]);
        expect(await token1.balanceOf(vaultAddress)).to.eq(expected[1]);
      });
    }

    it('a community fee that would take the reserve over max uint 128 reverts, so the pending fee stays within the reserve', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await pool.setCommunityFee(1000);
      await token0.approve(swapTarget, MaxUint256);
      await token1.approve(swapTarget, MaxUint256);
      await flash(0, 0, wallet.address, 1, 1);

      for (const token of [0, 1]) {
        const label = `token${token}`;
        const pay = (amount: bigint) => flash(0, 0, wallet.address, token == 0 ? amount : 0n, token == 1 ? amount : 0n);
        const reserve = (await pool.getReserves())[token];
        const pending = (await pool.getCommunityFeePending())[token];

        await expect(pay(MaxUint128 - reserve + 1n), label).to.be.revertedWithoutReason();
        expect((await pool.getReserves())[token], label).to.eq(reserve);
        expect((await pool.getCommunityFeePending())[token], label).to.eq(pending);

        // a fee that fills the reserve exactly is still taken
        await pay(MaxUint128 - reserve);
        expect((await pool.getReserves())[token], label).to.eq(MaxUint128);
        expect((await pool.getCommunityFeePending())[token], label).to.eq(pending + MaxUint128 - reserve);
      }
    });

    describe('after liquidity added', () => {
      let balanceToken0: bigint;
      let balanceToken1: bigint;
      beforeEach('add some tokens', async () => {
        await initializeAtZeroTick(pool);
        [balanceToken0, balanceToken1] = await Promise.all([token0.balanceOf(pool), token1.balanceOf(pool)]);
      });

      describe('fee off', () => {
        it('emits an event', async () => {
          await expect(flash(1001, 2001, other.address))
            .to.emit(pool, 'Flash')
            .withArgs(await swapTarget.getAddress(), other.address, 1001, 2001, 1, 1);
        });

        it('emits an event with the fee rounded up for 1 wei loans', async () => {
          await expect(flash(1, 1, other.address))
            .to.emit(pool, 'Flash')
            .withArgs(await swapTarget.getAddress(), other.address, 1, 1, 1, 1);
        });

        it('transfers the amount0 to the recipient', async () => {
          await expect(flash(100, 200, other.address))
            .to.emit(token0, 'Transfer')
            .withArgs(await pool.getAddress(), other.address, 100);
        });
        it('transfers the amount1 to the recipient', async () => {
          await expect(flash(100, 200, other.address))
            .to.emit(token1, 'Transfer')
            .withArgs(await pool.getAddress(), other.address, 200);
        });
        it('can flash only token0', async () => {
          await expect(flash(101, 0, other.address))
            .to.emit(token0, 'Transfer')
            .withArgs(await pool.getAddress(), other.address, 101)
            .to.not.emit(token1, 'Transfer');
        });
        it('can flash only token1', async () => {
          await expect(flash(0, 102, other.address))
            .to.emit(token1, 'Transfer')
            .withArgs(await pool.getAddress(), other.address, 102)
            .to.not.emit(token0, 'Transfer');
        });
        it('can flash max uint128', async () => {
          await token0.transfer(pool.getAddress(), MaxUint128);
          await token1.transfer(pool.getAddress(), MaxUint128);
          await expect(flash(MaxUint128, MaxUint128, other.address))
            .to.emit(token1, 'Transfer')
            .withArgs(await pool.getAddress(), other.address, MaxUint128);
        });
        it('can flash entire token balance', async () => {
          await expect(flash(balanceToken0, balanceToken1, other.address))
            .to.emit(token0, 'Transfer')
            .withArgs(await pool.getAddress(), other.address, balanceToken0)
            .to.emit(token1, 'Transfer')
            .withArgs(await pool.getAddress(), other.address, balanceToken1);
        });
        it('no-op if both amounts are 0', async () => {
          await expect(flash(0, 0, other.address)).to.not.emit(token0, 'Transfer').to.not.emit(token1, 'Transfer');
        });
        it('fails if flash amount is greater than token balance', async () => {
          await expect(flash(balanceToken0 + 1n, balanceToken1, other.address)).to.be.revertedWithCustomError(
            pool,
            'transferFailed'
          );
          await expect(flash(balanceToken0, balanceToken1 + 1n, other.address)).to.be.revertedWithCustomError(
            pool,
            'transferFailed'
          );
        });
        it('calls the flash callback on the sender with correct fee amounts', async () => {
          await expect(flash(1001, 2002, other.address)).to.emit(swapTarget, 'FlashCallback').withArgs(1, 1);
        });
        it('increases the fee growth by the expected amount', async () => {
          await flash(1001, 2002, other.address);
          expect(await pool.totalFeeGrowth0Token()).to.eq(0);
          expect(await pool.totalFeeGrowth1Token()).to.eq(0);

          await pool.burn(minTick, maxTick, 0, '0x');
          expect(await pool.totalFeeGrowth0Token()).to.eq(2n ** 128n / expandTo18Decimals(2));
          expect(await pool.totalFeeGrowth1Token()).to.eq(2n ** 128n / expandTo18Decimals(2));
        });
        it('increases the fee growth by the expected amount after unexpected donation of token0', async () => {
          await token0.transfer(pool, expandTo18Decimals(2));
          await flash(1001, 2002, other.address);
          expect(await pool.totalFeeGrowth1Token()).to.eq(0);

          await pool.burn(minTick, maxTick, 0, '0x');
          expect(await pool.totalFeeGrowth0Token()).to.eq(
            ((expandTo18Decimals(2) + 1n) * 2n ** 128n) / expandTo18Decimals(2)
          );
          expect(await pool.totalFeeGrowth1Token()).to.eq(2n ** 128n / expandTo18Decimals(2));
        });
        it('increases the fee growth by the expected amount after unexpected donation of token1', async () => {
          await token1.transfer(pool, expandTo18Decimals(1));
          await flash(1001, 2002, other.address);
          expect(await pool.totalFeeGrowth0Token()).to.eq(0);

          await pool.burn(minTick, maxTick, 0, '0x');
          expect(await pool.totalFeeGrowth0Token()).to.eq(2n ** 128n / expandTo18Decimals(2));
          expect(await pool.totalFeeGrowth1Token()).to.eq(
            ((expandTo18Decimals(1) + 1n) * 2n ** 128n) / expandTo18Decimals(2)
          );
        });
        it('increases the fee growth by the expected amount after unexpected donation', async () => {
          await token0.transfer(pool, expandTo18Decimals(2));
          await token1.transfer(pool, expandTo18Decimals(1));
          await flash(1001, 2002, other.address);

          await pool.burn(minTick, maxTick, 0, '0x');
          expect(await pool.totalFeeGrowth0Token()).to.eq(
            ((expandTo18Decimals(2) + 1n) * 2n ** 128n) / expandTo18Decimals(2)
          );
          expect(await pool.totalFeeGrowth1Token()).to.eq(
            ((expandTo18Decimals(1) + 1n) * 2n ** 128n) / expandTo18Decimals(2)
          );
        });
        it('fails if the fee or the original balance is not returned in either token', async () => {
          for (const [label, paid] of [
            ['balance not returned', 999],
            ['fee not paid', 1000],
          ] as [string, number][]) {
            await expect(flash(1000, 0, other.address, paid, 0), label).to.be.revertedWithCustomError(
              pool,
              'flashInsufficientPaid0'
            );
            await expect(flash(0, 1000, other.address, 0, paid), label).to.be.revertedWithCustomError(
              pool,
              'flashInsufficientPaid1'
            );
          }
        });
        it('allows donating token0', async () => {
          await expect(flash(0, 0, ZeroAddress, 567, 0))
            .to.emit(token0, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 567)
            .to.not.emit(token1, 'Transfer');
          await pool.burn(minTick, maxTick, 0, '0x');
          expect(await pool.totalFeeGrowth0Token()).to.eq((567n * 2n ** 128n) / expandTo18Decimals(2));
        });
        it('allows donating token1', async () => {
          await expect(flash(0, 0, ZeroAddress, 0, 678))
            .to.emit(token1, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 678)
            .to.not.emit(token0, 'Transfer');
          await pool.burn(minTick, maxTick, 0, '0x');
          expect(await pool.totalFeeGrowth1Token()).to.eq((678n * 2n ** 128n) / expandTo18Decimals(2));
        });
        it('allows donating token0 and token1 together', async () => {
          await expect(flash(0, 0, ZeroAddress, 789, 1234))
            .to.emit(token0, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 789)
            .to.emit(token1, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 1234);

          await pool.burn(minTick, maxTick, 0, '0x');

          expect(await pool.totalFeeGrowth0Token()).to.eq((789n * 2n ** 128n) / expandTo18Decimals(2));
          expect(await pool.totalFeeGrowth1Token()).to.eq((1234n * 2n ** 128n) / expandTo18Decimals(2));
        });
      });

      describe('fee on', () => {
        beforeEach('turn community fee on', async () => {
          await pool.setCommunityFee(170);
        });

        it('increases the fee growth by the expected amount', async () => {
          await flash(20020, 16016 * 5, other.address);
          expect(await pool.totalFeeGrowth0Token()).to.eq(0);
          expect(await pool.totalFeeGrowth1Token()).to.eq(0);

          await pool.burn(minTick, maxTick, 0, '0x');

          expect(await pool.totalFeeGrowth0Token()).to.eq((3n * 2n ** 128n) / expandTo18Decimals(2));
          expect(await pool.totalFeeGrowth1Token()).to.eq((8n * 2n ** 128n) / expandTo18Decimals(2));

          const [communityFeePending0, communityFeePending1] = await pool.getCommunityFeePending();
          expect(communityFeePending0).to.eq(0);
          expect(communityFeePending1).to.eq(1);
        });
        it('allows donating token0', async () => {
          await expect(flash(0, 0, ZeroAddress, 567, 0))
            .to.emit(token0, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 567)
            .to.not.emit(token1, 'Transfer');

          await pool.burn(minTick, maxTick, 0, '0x');

          const [communityFeePending0] = await pool.getCommunityFeePending();
          expect(Number(communityFeePending0.toString())).to.eq(96);

          expect(await pool.totalFeeGrowth0Token()).to.eq((471n * 2n ** 128n) / expandTo18Decimals(2));
        });
        it('allows donating token1', async () => {
          await expect(flash(0, 0, ZeroAddress, 0, 678))
            .to.emit(token1, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 678)
            .to.not.emit(token0, 'Transfer');

          await pool.burn(minTick, maxTick, 0, '0x');

          const [, communityFeePending1] = await pool.getCommunityFeePending();
          expect(Number(communityFeePending1.toString())).to.eq(115);

          expect(await pool.totalFeeGrowth1Token()).to.eq((563n * 2n ** 128n) / expandTo18Decimals(2));
        });
        it('allows donating token0 and token1 together', async () => {
          await expect(flash(0, 0, ZeroAddress, 789, 1234))
            .to.emit(token0, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 789)
            .to.emit(token1, 'Transfer')
            .withArgs(wallet.address, await pool.getAddress(), 1234);

          await pool.burn(minTick, maxTick, 0, '0x');

          const [communityFeePending0, communityFeePending1] = await pool.getCommunityFeePending();
          expect(Number(communityFeePending0.toString())).to.eq(134);
          expect(Number(communityFeePending1.toString())).to.eq(209);

          expect(await pool.totalFeeGrowth0Token()).to.eq((655n * 2n ** 128n) / expandTo18Decimals(2));
          expect(await pool.totalFeeGrowth1Token()).to.eq((1025n * 2n ** 128n) / expandTo18Decimals(2));
        });
      });
    });
  });

  describe('With plugin', () => {
    let poolPlugin : MockPoolPlugin;

    beforeEach('initialize the pool', async () => {
      const MockPoolPluginFactory = await ethers.getContractFactory('MockPoolPlugin');
      poolPlugin = (await MockPoolPluginFactory.deploy(await pool.getAddress())) as any as MockPoolPlugin;
      await pool.setPlugin(poolPlugin);
      await pool.setPluginConfig(2047); // all hooks, the dynamic fee and the amount deltas
      await pool.initialize(encodePriceSqrt(1, 1));
      // with the dynamic fee the plugin sets the fee of every swap, so keep the pool fee
      await poolPlugin.setDynamicFee((await pool.globalState()).lastFee);
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
    });

    it('swap works with max dynamic fee value', async () => {
      await poolPlugin.setDynamicFee(999999);
      // all but a millionth of the input is taken as the fee
      await expect(swapExact0For1(expandTo18Decimals(1), wallet.address)).to.changeTokenBalance(
        token1,
        wallet,
        999999000000n
      );
    })

    it('swap fails if the dynamic fee reaches 100%', async () => {
      await poolPlugin.setDynamicFee(1000000);
      await expect(swapExact0For1(expandTo18Decimals(1), wallet.address)).to.be.revertedWithCustomError(
        pool,
        'invalidOverrideFee'
      );
    })

    it('swap fails if plugin returns incorrect beforeSwap selector', async () => {
      await poolPlugin.setSelectorDisable(1); // disable BEFORE_SWAP_FLAG selector
      await poolPlugin.setDynamicFee(5000);

      const selector = poolPlugin.interface.getFunction('beforeSwap').selector;
      await expect(swapExact0For1(expandTo18Decimals(1), wallet.address))
        .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
        .withArgs(selector);
    })

    it('communityFee is charged from dynamic fee', async () => {
      await poolPlugin.setDynamicFee(5000);
      await pool.setCommunityFee(500);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      await swapExact0For1(expandTo18Decimals(1), wallet.address);
      const communityFees = await  pool.getCommunityFeePending();

      expect(communityFees[0]).to.be.eq((expandTo18Decimals(1) * 5n * 5n * 2n) / 10000n);
    })

    it('emits an event with dynamic fee on swap', async () => {
      await poolPlugin.setDynamicFee(4000);
      await expect(swapExact0For1(expandTo18Decimals(1), wallet.address)).to.be.emit(pool, 'SwapFee').withArgs(
        await swapTarget.getAddress(),
        4000,
        0,
        0
      )
    })

    // ---- Error cases ----

    it('reverts if afterSwapCalculation returns incorrect selector', async () => {
      await poolPlugin.setSelectorDisable(512); // disable AFTER_SWAP_CALCULATION_FLAG selector (1 << 9)
      await poolPlugin.setAmountOutDecrease(expandTo18Decimals(1) / 100n);
      const selector = poolPlugin.interface.getFunction('afterSwapCalculation').selector;
      await expect(swapExact0For1(expandTo18Decimals(1), wallet.address))
        .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
        .withArgs(selector);
    })

    // ---- Deltas at the edges of a swap ----

    // the same swap in both directions, with the payment on the callback and in advance
    const edgeSwaps = [
      { zeroToOne: true, inAdvance: false },
      { zeroToOne: false, inAdvance: false },
      { zeroToOne: true, inAdvance: true },
      { zeroToOne: false, inAdvance: true },
    ];
    const edgeName = (zeroToOne: boolean, inAdvance: boolean) =>
      `${zeroToOne ? '0 -> 1' : '1 -> 0'}${inAdvance ? ', payment in advance' : ''}`;
    const edgeSwap = (zeroToOne: boolean, inAdvance: boolean): SwapFunction =>
      zeroToOne
        ? inAdvance ? swapExact0For1SupportingFee : swapExact0For1
        : inAdvance ? swapExact1For0SupportingFee : swapExact1For0;
    const expectReservesMatchBalances = async () =>
      expect(await pool.getReserves()).to.deep.eq([await token0.balanceOf(pool), await token1.balanceOf(pool)]);

    for (const { zeroToOne, inAdvance } of edgeSwaps) {
      const [tokenIn, tokenOut] = zeroToOne ? [() => token0, () => token1] : [() => token1, () => token0];

      it(`amountOutDecrease can take the whole output, the recipient then gets nothing (${edgeName(zeroToOne, inAdvance)})`, async () => {
        const amountIn = expandTo18Decimals(1) / 10n;
        // the output of this swap without deltas
        const output = 90867766716668939n;
        await poolPlugin.setAmountOutDecrease(output);

        const tx = await edgeSwap(zeroToOne, inAdvance)(amountIn, wallet.address);
        await expect(tx).to.changeTokenBalances(tokenOut(), [wallet, poolPlugin, pool], [0, output, -output]);
        await expect(tx).to.changeTokenBalances(tokenIn(), [wallet, poolPlugin, pool], [-amountIn, 0, amountIn]);
        await expect(tx)
          .to.emit(pool, 'Swap')
          .withArgs(
            await swapTarget.getAddress(),
            wallet.address,
            zeroToOne ? amountIn : 0,
            zeroToOne ? 0 : amountIn,
            zeroToOne ? 72028876325527830895535206452n : 87147017357565058136018668172n,
            expandTo18Decimals(1),
            zeroToOne ? -1906 : 1905
          );
        await expectReservesMatchBalances();
      })

      it(`amountInDecrease can leave a single wei of the input to the swap (${edgeName(zeroToOne, inAdvance)})`, async () => {
        const amountIn = expandTo18Decimals(1) / 10n;
        await poolPlugin.setAmountInDecrease(amountIn - 1n);

        // the last wei is too small to move the price and stays in the pool as the fee
        const tx = await edgeSwap(zeroToOne, inAdvance)(amountIn, wallet.address);
        await expect(tx).to.changeTokenBalances(tokenIn(), [wallet, poolPlugin, pool], [-amountIn, amountIn - 1n, 1]);
        await expect(tx).to.changeTokenBalances(tokenOut(), [wallet, poolPlugin, pool], [0, 0, 0]);
        expect(await (zeroToOne ? pool.totalFeeGrowth0Token() : pool.totalFeeGrowth1Token())).to.eq(
          2n ** 128n / expandTo18Decimals(1)
        );
        expect((await pool.globalState()).price).to.eq(encodePriceSqrt(1, 1));
        await expectReservesMatchBalances();
      })

      it(`exactIn stopped by the price limit charges the spent input plus the whole amountInDecrease (${edgeName(zeroToOne, inAdvance)})`, async () => {
        const decrease = expandTo18Decimals(1) / 100n;
        await poolPlugin.setAmountInDecrease(decrease);
        const limit = zeroToOne ? encodePriceSqrt(99, 100) : encodePriceSqrt(100, 99);

        // the limit is reached long before the budget is used up, a payment in advance gets the rest back
        const tx = await edgeSwap(zeroToOne, inAdvance)(expandTo18Decimals(1), wallet.address, limit);
        await expect(tx).to.changeTokenBalances(
          tokenIn(),
          [wallet, poolPlugin, pool],
          [-(5040335426925539n + decrease), decrease, 5040335426925539n]
        );
        await expect(tx).to.changeTokenBalances(tokenOut(), [wallet, poolPlugin], [5012562893380045n, 0]);
        expect((await pool.globalState()).price).to.eq(limit);
        await expectReservesMatchBalances();
      })
    }

    it('deltas are not applied to a swap made by the plugin itself', async () => {
      await poolPlugin.setAmountInDecrease(1000);
      await poolPlugin.setAmountOutDecrease(100);
      await token0.transfer(poolPlugin, expandTo18Decimals(1));
      const pluginAddress = await poolPlugin.getAddress();

      // the plugin sells 10000 token0, neither delta may cut into that swap
      const tx = await poolPlugin.swap();
      await expect(tx)
        .to.emit(pool, 'Swap')
        .withArgs(
          pluginAddress,
          pluginAddress,
          10000,
          -9994,
          79228162514263545708059620272n,
          expandTo18Decimals(1),
          -1
        );
      await expect(tx).to.not.emit(poolPlugin, 'BeforeSwap');
      await expect(tx).to.not.emit(poolPlugin, 'AfterSwapCalculation');
      await expect(tx).to.not.emit(poolPlugin, 'AfterSwap');
    })

  })

  describe('PermissionedActions', async () => {
    describe('#setCommunityFee', () => {
      beforeEach('initialize the pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
      });

      it('cannot be positive without vault', async () => {
        await pool.setCommunityVault(ZeroAddress);
        await expect(pool.setCommunityFee(1)).to.be.revertedWithCustomError(pool, 'invalidNewCommunityFee');
      });

      it('can only be called by the Algebra fee manager', async () => {
        await expect(pool.connect(other).setCommunityFee(200)).to.be.revertedWithCustomError(pool, 'notAllowed');
      });

      it('cannot be called by the factory owner or a pools administrator who is not the Algebra fee manager', async () => {
        await factory.grantRole(await factory.POOLS_ADMINISTRATOR_ROLE(), other.address);
        await expect(pool.connect(other).setCommunityFee(200)).to.be.revertedWithCustomError(pool, 'notAllowed');

        await factory.transferAlgebraFeeManagerRole(other.address);
        await factory.connect(other).acceptAlgebraFeeManagerRole();
        // the wallet is still the owner of the factory
        await expect(pool.setCommunityFee(200)).to.be.revertedWithCustomError(pool, 'notAllowed');
        await expect(pool.connect(other).setCommunityFee(200)).to.emit(pool, 'CommunityFee').withArgs(200);
      });

      it('sets, changes and turns off community fee, emitting an event each time', async () => {
        for (const fee of [1000, 250, 140, 100, 0]) {
          await expect(pool.setCommunityFee(fee), `fee ${fee}`).to.emit(pool, 'CommunityFee').withArgs(fee);
          expect((await pool.globalState()).communityFee, `fee ${fee}`).to.eq(fee);
        }
      });
      it('fails if fee is gt 100% or unchanged', async () => {
        await expect(pool.setCommunityFee(1001)).to.be.revertedWithCustomError(pool, 'invalidNewCommunityFee');
        await pool.setCommunityFee(200);
        await expect(pool.setCommunityFee(200)).to.be.revertedWithCustomError(pool, 'invalidNewCommunityFee');
      });
    });

    describe('#setCommunityVault', () => {
      beforeEach('initialize the pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
      });

      it('can only be called by the Algebra fee manager', async () => {
        await expect(pool.connect(other).setCommunityVault(other.address)).to.be.revertedWithCustomError(
          pool,
          'notAllowed'
        );
      });

      it('cannot be called by the factory owner or a pools administrator who is not the Algebra fee manager', async () => {
        await factory.grantRole(await factory.POOLS_ADMINISTRATOR_ROLE(), other.address);
        await expect(pool.connect(other).setCommunityVault(other.address)).to.be.revertedWithCustomError(pool, 'notAllowed');

        await factory.transferAlgebraFeeManagerRole(other.address);
        await factory.connect(other).acceptAlgebraFeeManagerRole();
        // the wallet is still the owner of the factory
        await expect(pool.setCommunityVault(wallet.address)).to.be.revertedWithCustomError(pool, 'notAllowed');
        await expect(pool.connect(other).setCommunityVault(wallet.address)).to.emit(pool, 'CommunityVault').withArgs(wallet.address);
      });

      it('sets, changes, repeats and clears community vault, emitting an event each time', async () => {
        // the pool from the fixture already has a vault, so the first step changes it too
        const steps = [
          { label: 'new', vault: other.address },
          { label: 'the same again', vault: other.address },
          { label: 'another', vault: wallet.address },
          { label: 'zero', vault: ZeroAddress },
        ];
        for (const { label, vault } of steps) {
          const tx = await pool.setCommunityVault(vault);
          await expect(tx, label).to.emit(pool, 'CommunityVault').withArgs(vault);
          // the community fee is off, so there is nothing to turn off along with the vault
          await expect(tx, label).to.not.emit(pool, 'CommunityFee');
          expect(await pool.communityVault(), label).to.eq(vault);
        }
      });
      it('turns the community fee off along with the vault', async () => {
        await pool.setCommunityFee(200);
        const tx = await pool.setCommunityVault(ZeroAddress);
        await expect(tx).to.emit(pool, 'CommunityVault').withArgs(ZeroAddress);
        await expect(tx).to.emit(pool, 'CommunityFee').withArgs(0);
        expect(await pool.communityVault()).to.eq(ZeroAddress);
        expect((await pool.globalState()).communityFee).to.eq(0);
      });
    });

    describe('#setTickSpacing', () => {
      beforeEach('initialize the pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
      });

      it('setTickspacing works up to the bounds, emitting an event each time', async () => {
        for (const spacing of [100, 500, 1]) {
          await expect(pool.setTickSpacing(spacing), `spacing ${spacing}`)
            .to.emit(pool, 'TickSpacing')
            .withArgs(spacing);
          expect(await pool.tickSpacing(), `spacing ${spacing}`).to.eq(spacing);
        }
      });
      it('setTickspacing can be called only by owner', async () => {
        await expect(pool.connect(other).setTickSpacing(100)).to.be.revertedWithCustomError(pool, 'notAllowed');
      });
      it('cannot setTickSpacing gt 500, lt 1, min int24 or the current value', async () => {
        for (const spacing of [501, 0, -8388608, 60]) {
          await expect(pool.setTickSpacing(spacing), `spacing ${spacing}`).to.be.revertedWithCustomError(
            pool,
            'invalidNewTickSpacing'
          );
        }
      });
    });

    describe('#plugin', () => {
      let poolPlugin: MockPoolPlugin;
      let callbackData: string;
      beforeEach('create plugin', async () => {
        const MockPoolPluginFactory = await ethers.getContractFactory('MockPoolPlugin');
        poolPlugin = (await MockPoolPluginFactory.deploy(pool)) as any as MockPoolPlugin;
        await pool.setPlugin(poolPlugin);
        await pool.setPluginConfig(255);
        callbackData = encodeCallback(wallet.address);
      });

      it('before initialize the hook is called', async () => {
        await expect(pool.initialize(encodePriceSqrt(1, 1)))
          .to.be.emit(poolPlugin, 'BeforeInitialize')
          .withArgs(wallet.address, encodePriceSqrt(1, 1));
      });

      it('a config set by the plugin in beforeInitialize already applies to afterInitialize', async () => {
        // real plugins set their config from beforeInitialize, while the pool still has none
        const AFTER_INIT = 1 << 6;
        const plugin = await (await ethers.getContractFactory('MockConfigOnInitializePlugin')).deploy(pool, AFTER_INIT);
        await pool.setPlugin(plugin);
        await expect(pool.initialize(encodePriceSqrt(1, 1)))
          .to.emit(pool, 'PluginConfig')
          .withArgs(AFTER_INIT)
          .to.emit(plugin, 'AfterInitialize')
          .withArgs(wallet.address, encodePriceSqrt(1, 1), 0);
      });

      it('after initialize the hook is called', async () => {
        await expect(pool.initialize(encodePriceSqrt(1, 1)))
          .to.be.emit(poolPlugin, 'AfterInitialize')
          .withArgs(wallet.address, encodePriceSqrt(1, 1), 0);
      });

      it('before mint the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await expect(mint(wallet.address, minTick, maxTick, expandTo18Decimals(1)))
          .to.be.emit(poolPlugin, 'BeforeModifyPosition')
          .withArgs(
            await swapTarget.getAddress(),
            wallet.address,
            minTick,
            maxTick,
            expandTo18Decimals(1),
            callbackData
          );
      });

      it('after mint the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await expect(mint(wallet.address, minTick, maxTick, expandTo18Decimals(1)))
          .to.be.emit(poolPlugin, 'AfterModifyPosition')
          .withArgs(
            await swapTarget.getAddress(),
            wallet.address,
            minTick,
            maxTick,
            expandTo18Decimals(1),
            expandTo18Decimals(1),
            expandTo18Decimals(1),
            callbackData
          );
      });

      it('before burn the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(pool.burn(minTick, maxTick, expandTo18Decimals(1), '0x'))
          .to.be.emit(poolPlugin, 'BeforeModifyPosition')
          .withArgs(wallet.address, wallet.address, minTick, maxTick, expandTo18Decimals(-1), '0x');
      });

      it('after burn the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(pool.burn(minTick, maxTick, expandTo18Decimals(1), '0x'))
          .to.be.emit(poolPlugin, 'AfterModifyPosition')
          .withArgs(
            wallet.address,
            wallet.address,
            minTick,
            maxTick,
            expandTo18Decimals(-1),
            expandTo18Decimals(1) - 1n,
            expandTo18Decimals(1) - 1n,
            '0x'
          );
      });

      it('before swap fee on transfer tokens the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(swapExact1For0SupportingFee(10000, wallet.address))
          .to.be.emit(poolPlugin, 'BeforeSwap')
          .withArgs(
            await swapTarget.getAddress(),
            wallet.address,
            false,
            10000,
            MAX_SQRT_RATIO - 1n,
            true,
            callbackData
          );
      });

      it('after swap fee on transfer tokens the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await poolPlugin.setDynamicFee((await pool.globalState()).lastFee); // keep the pool fee
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(swapExact1For0SupportingFee(10000, wallet.address))
          .to.be.emit(poolPlugin, 'AfterSwap')
          .withArgs(
            await swapTarget.getAddress(),
            wallet.address,
            false,
            10000,
            MAX_SQRT_RATIO - 1n,
            -9994,
            10000,
            callbackData
          );
      });

      it('before swap the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(swapExact0For1(10000, wallet.address))
          .to.be.emit(poolPlugin, 'BeforeSwap')
          .withArgs(
            await swapTarget.getAddress(),
            wallet.address,
            true,
            10000,
            MIN_SQRT_RATIO + 1n,
            false,
            callbackData
          );
      });

      it('after swap the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await poolPlugin.setDynamicFee((await pool.globalState()).lastFee); // keep the pool fee
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(swapExact0For1(10000, wallet.address))
          .to.be.emit(poolPlugin, 'AfterSwap')
          .withArgs(
            await swapTarget.getAddress(),
            wallet.address,
            true,
            10000,
            MIN_SQRT_RATIO + 1n,
            10000,
            -9994,
            callbackData
          );
      });

      it('before flash the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        callbackData = encodeCallback(wallet.address, 101n, 201n);
        await expect(flash(100, 200, other.address))
          .to.be.emit(poolPlugin, 'BeforeFlash')
          .withArgs(await swapTarget.getAddress(), other.address, 100, 200, callbackData);
      });

      it('after flash the hook is called', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        callbackData = encodeCallback(wallet.address, 101n, 201n);
        await expect(flash(100, 200, other.address))
          .to.emit(poolPlugin, 'AfterFlash')
          .withArgs(await swapTarget.getAddress(), other.address, 100, 200, 1, 1, callbackData);
      });

      it('transaction reverted if plugin returns incorrect selector for beforeInitialized hook', async () => {
        await poolPlugin.setSelectorDisable(128);
        const selector = poolPlugin.interface.getFunction('beforeInitialize').selector;
        await expect(pool.initialize(encodePriceSqrt(1, 1)))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('transaction reverted if plugin returns incorrect selector for afterInitialized hook', async () => {
        await poolPlugin.setSelectorDisable(64);
        const selector = poolPlugin.interface.getFunction('afterInitialize').selector;
        await expect(pool.initialize(encodePriceSqrt(1, 1)))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('transaction reverted if plugin returns incorrect selector for beforeModifyPosition hook', async () => {
        await poolPlugin.setSelectorDisable(4);
        await pool.initialize(encodePriceSqrt(1, 1));
        const selector = poolPlugin.interface.getFunction('beforeModifyPosition').selector;
        await expect(mint(wallet.address, minTick, maxTick, expandTo18Decimals(1)))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('transaction reverted if plugin returns incorrect selector for afterModifyPosition hook', async () => {
        await poolPlugin.setSelectorDisable(8);
        await pool.initialize(encodePriceSqrt(1, 1));
        const selector = poolPlugin.interface.getFunction('afterModifyPosition').selector;
        await expect(mint(wallet.address, minTick, maxTick, expandTo18Decimals(1)))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('transaction reverted if plugin returns incorrect selector for beforeSwap hook', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await poolPlugin.setSelectorDisable(1);
        const selector = poolPlugin.interface.getFunction('beforeSwap').selector;
        await expect(swapExact0For1(10000, wallet.address))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('transaction reverted if plugin returns incorrect selector for afterSwap hook', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await poolPlugin.setSelectorDisable(2);
        const selector = poolPlugin.interface.getFunction('afterSwap').selector;
        await expect(swapExact0For1(10000, wallet.address))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('transaction reverted if plugin returns incorrect selector for beforeFlash hook', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await poolPlugin.setSelectorDisable(16);
        const selector = poolPlugin.interface.getFunction('beforeFlash').selector;
        await expect(flash(100, 200, other.address))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('transaction reverted if plugin returns incorrect selector for afterFlash hook', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await poolPlugin.setSelectorDisable(32);
        const selector = poolPlugin.interface.getFunction('afterFlash').selector;
        await expect(flash(100, 200, other.address))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('each flag alone calls only its own hook, beforeInitialize is called without a flag', async () => {
        // the bits of the config are a part of the plugin interface
        const rows: [string, number, string[]][] = [
          ['no flags', 0, []],
          ['BEFORE_SWAP', 1, ['BeforeSwap']],
          ['AFTER_SWAP', 1 << 1, ['AfterSwap', 'AfterSwapFee']],
          ['BEFORE_POSITION_MODIFY', 1 << 2, ['BeforeModifyPosition']],
          ['AFTER_POSITION_MODIFY', 1 << 3, ['AfterModifyPosition']],
          ['BEFORE_FLASH', 1 << 4, ['BeforeFlash']],
          ['AFTER_FLASH', 1 << 5, ['AfterFlash']],
          ['AFTER_INIT', 1 << 6, ['AfterInitialize']],
          ['AFTER_CROSS', 1 << 8, ['AfterCross']],
          ['AFTER_SWAP_CALCULATION', 1 << 9, ['AfterSwapCalculation']],
        ];
        const pluginAddress = await poolPlugin.getAddress();
        const snapshot = await takeSnapshot();
        for (const [label, config, hooks] of rows) {
          await snapshot.restore();
          await pool.setPluginConfig(config);
          const txs = [
            await pool.initialize(encodePriceSqrt(1, 1)),
            await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1)),
            // initialized ticks below the price for the swap to cross
            await mint(wallet.address, -120, -60, expandTo18Decimals(1)),
            await swapToLowerPrice(encodePriceSqrt(98, 100), wallet.address),
            await pool.burn(minTick, maxTick, 1, '0x'),
            await flash(100, 200, other.address),
          ];
          const emitted = new Set<string>();
          for (const tx of txs)
            for (const log of (await tx.wait())!.logs)
              if (log.address == pluginAddress) emitted.add(poolPlugin.interface.parseLog(log)!.name);
          expect([...emitted].sort(), label).to.deep.eq(['BeforeInitialize', ...hooks].sort());
        }
      });

      it('hooks are disabled after a config change', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(flash(100, 200, other.address)).to.be.emit(poolPlugin, 'AfterFlash');
        await pool.setPluginConfig(223);
        await expect(flash(100, 200, other.address)).not.to.be.emit(poolPlugin, 'AfterFlash');
      });

      it('before/after modify hook is not called if caller is a plugin,', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await token0.transfer(poolPlugin, expandTo18Decimals(1))
        await token1.transfer(poolPlugin, expandTo18Decimals(1))
        await expect(poolPlugin.mint()).not.to.be.emit(poolPlugin, 'BeforeModifyPosition');
        await expect(poolPlugin.mint()).not.to.be.emit(poolPlugin, 'AfterModifyPosition');
      });

      it('afterCross hook is not called when no tick is crossed', async () => {
        await pool.setPluginConfig(511);
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(10));
        await expect(swapExact0For1(1000, wallet.address))
          .not.to.emit(poolPlugin, 'AfterCross');
      });

      it('afterCross hook is disabled after pluginConfig change', async () => {
        await pool.setPluginConfig(511);
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, -120, 120, expandTo18Decimals(1));
        await mint(wallet.address, -240, -120, expandTo18Decimals(1));
        await expect(swapExact0For1(expandTo18Decimals(1) / 4n, wallet.address))
          .to.emit(poolPlugin, 'AfterCross');
        await pool.setPluginConfig(255); // disable AFTER_CROSS_FLAG
        await expect(swapExact1For0(expandTo18Decimals(1) / 4n, wallet.address))
          .not.to.emit(poolPlugin, 'AfterCross');
        // the swap did cross ticks -240, -120 and 120, so the hook had a chance to be called
        expect((await pool.globalState()).tick).to.be.gt(120);
      });

      it('transaction reverted if plugin returns incorrect selector for afterCross hook', async () => {
        await pool.setPluginConfig(511);
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, -120, 120, expandTo18Decimals(1));
        await mint(wallet.address, -240, -120, expandTo18Decimals(1));
        await poolPlugin.setSelectorDisable(256); // AFTER_CROSS_FLAG
        const selector = poolPlugin.interface.getFunction('afterCross').selector;
        await expect(swapExact0For1(expandTo18Decimals(1), wallet.address))
          .to.be.revertedWithCustomError(pool, 'invalidHookResponse')
          .withArgs(selector);
      });

      it('afterCross hook is not called if caller is a plugin', async () => {
        await pool.setPluginConfig(511);
        await pool.initialize(encodePriceSqrt(1, 1));
        // liquidity thin enough for the 10000 wei of the plugin's own swap to cross tick -60
        await mint(wallet.address, -60, 60, 1000000);
        await mint(wallet.address, -600, -60, 1000000);
        await token0.transfer(poolPlugin, expandTo18Decimals(1));
        await token1.transfer(poolPlugin, expandTo18Decimals(1));
        await expect(poolPlugin.swap()).not.to.emit(poolPlugin, 'AfterCross');
        expect((await pool.globalState()).tick).to.be.lt(-60);
      });

      it('afterCross hook is called at each crossed tick with correct params (zeroToOne)', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));

        const liq1 = expandTo18Decimals(3);
        const liq2 = expandTo18Decimals(2);
        const liq3 = expandTo18Decimals(1);
        await mint(wallet.address, -60, 60, liq1);
        await mint(wallet.address, -120, -60, liq2);
        await mint(wallet.address, -180, -120, liq3);

        const tickMathFactory = await ethers.getContractFactory('TickMathTest');
        const tickMath = (await tickMathFactory.deploy()) as any as TickMathTest;
        const priceMathFactory = await ethers.getContractFactory('PriceMovementMathTest');
        const priceMath = (await priceMathFactory.deploy()) as any as PriceMovementMathTest;

        const sqrtPriceMinus60 = await tickMath.getSqrtRatioAtTick(-60);
        const sqrtPriceMinus120 = await tickMath.getSqrtRatioAtTick(-120);

        const [, input1, , fee1] = await priceMath.movePriceTowardsTarget(
          encodePriceSqrt(1, 1), sqrtPriceMinus60, liq1, expandTo18Decimals(1), 500
        );
        const remaining1 = expandTo18Decimals(1) - (input1 + fee1);

        const [, input2, , fee2] = await priceMath.movePriceTowardsTarget(
          sqrtPriceMinus60, sqrtPriceMinus120, liq2, remaining1, 500
        );

        await expect(swapExact0For1(expandTo18Decimals(1), wallet.address))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, input1, fee1, -60, -(liq1 - liq2), liq1)
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, input2, fee2, -120, -(liq2 - liq3), liq2);
      });

      it('afterCross hook is called at each crossed tick with correct params (oneToZero)', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));
        const liq1 = expandTo18Decimals(3);
        const liq2 = expandTo18Decimals(2);
        const liq3 = expandTo18Decimals(1);
        await mint(wallet.address, -60, 60, liq1);
        await mint(wallet.address, 60, 120, liq2);
        await mint(wallet.address, 120, 180, liq3);

        const tickMathFactory = await ethers.getContractFactory('TickMathTest');
        const tickMath = (await tickMathFactory.deploy()) as any as TickMathTest;
        const priceMathFactory = await ethers.getContractFactory('PriceMovementMathTest');
        const priceMath = (await priceMathFactory.deploy()) as any as PriceMovementMathTest;

        const sqrtPrice60 = await tickMath.getSqrtRatioAtTick(60);
        const sqrtPrice120 = await tickMath.getSqrtRatioAtTick(120);

        const [, input1, , fee1] = await priceMath.movePriceTowardsTarget(
          encodePriceSqrt(1, 1), sqrtPrice60, liq1, expandTo18Decimals(1), 500
        );
        const remaining1 = expandTo18Decimals(1) - (input1 + fee1);

        const [, input2, , fee2] = await priceMath.movePriceTowardsTarget(
          sqrtPrice60, sqrtPrice120, liq2, remaining1, 500
        );

        await expect(swapExact1For0(expandTo18Decimals(1), wallet.address))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(false, input1, fee1, 60, -(liq1 - liq2), liq1)
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(false, input2, fee2, 120, -(liq2 - liq3), liq2);
      });

      it('afterCross hook receives feeStepAmount (not reduced by community fee)', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));
        await pool.setCommunityFee(500); // 50% community fee

        const liq = expandTo18Decimals(2);
        const liqBelow = expandTo18Decimals(1);
        await mint(wallet.address, -120, 120, liq);
        await mint(wallet.address, -240, -120, liqBelow);

        const tickMathFactory = await ethers.getContractFactory('TickMathTest');
        const tickMath = (await tickMathFactory.deploy()) as any as TickMathTest;
        const priceMathFactory = await ethers.getContractFactory('PriceMovementMathTest');
        const priceMath = (await priceMathFactory.deploy()) as any as PriceMovementMathTest;

        const sqrtPriceMinus120 = await tickMath.getSqrtRatioAtTick(-120);
        const [, expectedInput, , expectedFee] = await priceMath.movePriceTowardsTarget(
          encodePriceSqrt(1, 1), sqrtPriceMinus120, liq, expandTo18Decimals(1), 500
        );

        await expect(swapExact0For1(expandTo18Decimals(1), wallet.address))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, expectedInput, expectedFee, -120, -(liq - liqBelow), liq);
      });

      it('afterCross hook gets the step input without the fee when the fee is in the output token', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));
        await pool.setFeeMode(2); // the fee in token1, the output of a zeroToOne swap

        const liq1 = expandTo18Decimals(3);
        const liq2 = expandTo18Decimals(2);
        await mint(wallet.address, -60, 60, liq1);
        await mint(wallet.address, -120, -60, liq2);

        const tickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
        const priceMath = (await (await ethers.getContractFactory('PriceMovementMathTest')).deploy()) as any as PriceMovementMathTest;
        const [, input1, , fee1] = await priceMath.movePriceTowardsTargetWithFeeMode(
          false, encodePriceSqrt(1, 1), await tickMath.getSqrtRatioAtTick(-60), liq1, expandTo18Decimals(1), 500
        );

        await expect(swapExact0For1(expandTo18Decimals(1), wallet.address))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, input1, fee1, -60, -(liq1 - liq2), liq1);
      });

      it('afterSwap gets the fee after the last crossed tick if afterCross is enabled', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));

        const liq1 = expandTo18Decimals(3);
        const liq2 = expandTo18Decimals(2);
        const liq3 = expandTo18Decimals(1);
        await mint(wallet.address, -60, 60, liq1);
        await mint(wallet.address, -120, -60, liq2);
        await mint(wallet.address, -180, -120, liq3);

        const tickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
        const priceMath = (await (await ethers.getContractFactory('PriceMovementMathTest')).deploy()) as any as PriceMovementMathTest;
        const prices = [encodePriceSqrt(1, 1), ...(await Promise.all([-60, -120, -180].map((t) => tickMath.getSqrtRatioAtTick(t))))];
        // the input that moves the price through each range, the swap stops in the middle of the last one
        const steps = [];
        for (const [i, liq] of [liq1, liq2, liq3].entries())
          steps.push(await priceMath.movePriceTowardsTarget(prices[i], prices[i + 1], liq, expandTo18Decimals(1000), 500));
        const lastStepInput = (steps[2][1] + steps[2][3]) / 2n;
        const amount = steps[0][1] + steps[0][3] + steps[1][1] + steps[1][3] + lastStepInput;
        const [, , , lastStepFee] = await priceMath.movePriceTowardsTarget(prices[2], prices[3], liq3, lastStepInput, 500);
        const fees = [steps[0][3], steps[1][3], lastStepFee];

        await expect(swapExact0For1(amount, wallet.address))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, anyValue, fees[0], -60, anyValue, anyValue)
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, anyValue, fees[1], -120, anyValue, anyValue)
          .to.emit(poolPlugin, 'AfterSwapFee')
          .withArgs(fees[2]);
      });

      it('a swap stopped by the limit right on an initialized tick crosses it, so afterSwap gets no fee', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));
        const liquidity = expandTo18Decimals(3);
        await mint(wallet.address, -60, 60, liquidity);
        await mint(wallet.address, -120, -60, expandTo18Decimals(2));

        const tickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
        const priceMath = (await (
          await ethers.getContractFactory('PriceMovementMathTest')
        ).deploy()) as any as PriceMovementMathTest;
        const limit = await tickMath.getSqrtRatioAtTick(-60);
        const [, , , fee] = await priceMath.movePriceTowardsTarget(
          encodePriceSqrt(1, 1),
          limit,
          liquidity,
          expandTo18Decimals(1000),
          500,
        );

        await expect(swapExact0For1(expandTo18Decimals(1000), wallet.address, limit))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, anyValue, fee, -60, anyValue, anyValue)
          .to.emit(poolPlugin, 'AfterSwapFee')
          .withArgs(0);
        const { price, tick } = await pool.globalState();
        expect([price, tick]).to.deep.eq([limit, -61n]);

        // the swap back starts on the boundary and crosses the same tick first
        await expect(swapExact1For0(1000, wallet.address))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(false, anyValue, anyValue, -60, anyValue, anyValue);
      });

      it('afterSwap gets the fee in the output token when the fee is taken from the output', async () => {
        await pool.setPluginConfig(511 & ~128 & ~256); // without the dynamic fee and afterCross
        await pool.initialize(encodePriceSqrt(1, 1));
        const liquidity = expandTo18Decimals(3);
        await mint(wallet.address, -60, 60, liquidity);

        const tickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
        const priceMath = (await (await ethers.getContractFactory('PriceMovementMathTest')).deploy()) as any as PriceMovementMathTest;
        // small enough to stay inside the range, so a single step takes the whole swap
        const amount = expandTo18Decimals(1) / 1000n;
        // token1 mode with a 0 -> 1 swap and token0 mode with a 1 -> 0 swap both take the fee from the output
        for (const [feeMode, zeroToOne] of [
          [2, true],
          [1, false],
        ] as [number, boolean][]) {
          const label = `fee mode ${feeMode}, ${zeroToOne ? '0 -> 1' : '1 -> 0'}`;
          await pool.setFeeMode(feeMode);
          const price = (await pool.globalState()).price;
          const target = await tickMath.getSqrtRatioAtTick(zeroToOne ? -60 : 60);
          const step = await priceMath.movePriceTowardsTargetWithFeeMode(false, price, target, liquidity, amount, 500);
          const fee = step[3];
          expect(fee, label).to.be.gt(0);

          await expect((zeroToOne ? swapExact0For1 : swapExact1For0)(amount, wallet.address), label)
            .to.emit(poolPlugin, 'AfterSwapFee')
            .withArgs(fee);
        }
      });

      it('afterSwap gets the whole fee if afterCross is disabled', async () => {
        await pool.setPluginConfig(511 & ~128 & ~256); // without the dynamic fee and afterCross
        await pool.initialize(encodePriceSqrt(1, 1));

        const liq1 = expandTo18Decimals(3);
        const liq2 = expandTo18Decimals(2);
        const liq3 = expandTo18Decimals(1);
        await mint(wallet.address, -60, 60, liq1);
        await mint(wallet.address, -120, -60, liq2);
        await mint(wallet.address, -180, -120, liq3);

        const tickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
        const priceMath = (await (await ethers.getContractFactory('PriceMovementMathTest')).deploy()) as any as PriceMovementMathTest;
        const prices = [encodePriceSqrt(1, 1), ...(await Promise.all([-60, -120, -180].map((t) => tickMath.getSqrtRatioAtTick(t))))];
        // the input that moves the price through each range, the swap stops in the middle of the last one
        const steps = [];
        for (const [i, liq] of [liq1, liq2, liq3].entries())
          steps.push(await priceMath.movePriceTowardsTarget(prices[i], prices[i + 1], liq, expandTo18Decimals(1000), 500));
        const lastStepInput = (steps[2][1] + steps[2][3]) / 2n;
        const amount = steps[0][1] + steps[0][3] + steps[1][1] + steps[1][3] + lastStepInput;
        const [, , , lastStepFee] = await priceMath.movePriceTowardsTarget(prices[2], prices[3], liq3, lastStepInput, 500);
        const fees = [steps[0][3], steps[1][3], lastStepFee];

        await expect(swapExact0For1(amount, wallet.address))
          .to.emit(poolPlugin, 'AfterSwapFee')
          .withArgs(fees[0] + fees[1] + fees[2]);
      });

      it('afterSwap gets the whole fee if afterCross is enabled but no tick is crossed, paid on the callback or in advance', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));
        const liquidity = expandTo18Decimals(3);
        await mint(wallet.address, -60, 60, liquidity);

        const tickMath = (await (await ethers.getContractFactory('TickMathTest')).deploy()) as any as TickMathTest;
        const priceMath = (await (await ethers.getContractFactory('PriceMovementMathTest')).deploy()) as any as PriceMovementMathTest;
        const target = await tickMath.getSqrtRatioAtTick(-60);
        // small enough to stay inside the range
        const amount = expandTo18Decimals(1) / 1000n;
        for (const [label, swap] of [
          ['callback', swapExact0For1],
          ['in advance', swapExact0For1SupportingFee],
        ] as [string, SwapFunction][]) {
          const price = (await pool.globalState()).price;
          const step = await priceMath.movePriceTowardsTarget(price, target, liquidity, amount, 500);
          const tx = await swap(amount, wallet.address);
          await expect(tx, label).to.not.emit(poolPlugin, 'AfterCross');
          await expect(tx, label).to.emit(poolPlugin, 'AfterSwapFee').withArgs(step[3]);
        }
      });

      it('afterCross hook works correctly with zero-liquidity gap between ticks', async () => {
        await pool.setPluginConfig(511 & ~128); // without the dynamic fee, so the pool fee is applied
        await pool.initialize(encodePriceSqrt(1, 1));

        const liq = expandTo18Decimals(1);
        await mint(wallet.address, -60, 60, liq); 
        await mint(wallet.address, -240, -180, liq); 

        const tickMathFactory = await ethers.getContractFactory('TickMathTest');
        const tickMath = (await tickMathFactory.deploy()) as any as TickMathTest;
        const priceMathFactory = await ethers.getContractFactory('PriceMovementMathTest');
        const priceMath = (await priceMathFactory.deploy()) as any as PriceMovementMathTest;

        const sqrtPriceMinus60 = await tickMath.getSqrtRatioAtTick(-60);
        const [, input1, , fee1] = await priceMath.movePriceTowardsTarget(
          encodePriceSqrt(1, 1), sqrtPriceMinus60, liq, expandTo18Decimals(1), 500
        );

        await expect(swapExact0For1(expandTo18Decimals(1), wallet.address))
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, input1, fee1, -60, -liq, liq)
          .to.emit(poolPlugin, 'AfterCross')
          .withArgs(true, 0, 0, -180, liq, 0); // the gap has no liquidity
      });

    });

    describe('#setPlugin', () => {
      beforeEach('initialize the pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
      });
      it('can only be called by factory owner or administrator', async () => {
        await expect(pool.connect(other).setPlugin(other.address)).to.be.revertedWithCustomError(pool, 'notAllowed');
      });
      it('sets the plugin and emits an event', async () => {
        await expect(pool.setPlugin(other.address)).to.emit(pool, 'Plugin').withArgs(other.address);
        expect(await pool.plugin()).to.eq(other.address);
      });
      it('resets the plugin config', async () => {
        await pool.setPlugin(other.address);
        await pool.setPluginConfig(255);
        await expect(pool.setPlugin(wallet.address)).to.emit(pool, 'PluginConfig').withArgs(0);
        expect((await pool.globalState()).pluginConfig).to.eq(0);
      });
    });

    describe('#setPluginConfig', () => {
      beforeEach('initialize the pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
      });
      it('cannot be called by usual user', async () => {
        // with no plugin the call stops at pluginIsNotConnected before the access check
        await pool.setPlugin(wallet.address);
        await expect(pool.connect(other).setPluginConfig(1)).to.be.revertedWithCustomError(pool, 'notAllowed');
      });
      it('can be called by plugin', async () => {
        await pool.setPlugin(other.address);
        await expect(pool.connect(other).setPluginConfig(1)).to.be.emit(pool, 'PluginConfig').withArgs(1);
        expect((await pool.globalState()).pluginConfig).to.eq(1);
      });
      it('after the plugin is replaced, only the new one can change the config', async () => {
        const newPlugin = (await ethers.getSigners())[2];
        await pool.setPlugin(other.address);
        await pool.connect(other).setPluginConfig(1);
        await pool.setPlugin(newPlugin.address);
        await expect(pool.connect(other).setPluginConfig(1)).to.be.revertedWithCustomError(pool, 'notAllowed');
        await expect(pool.connect(newPlugin).setPluginConfig(1)).to.emit(pool, 'PluginConfig').withArgs(1);
      });
      it('reverts if admin sets non-zero pluginConfig in pool with zero plugin', async () => {
        await expect(pool.setPluginConfig(63)).to.be.revertedWithCustomError(pool, 'pluginIsNotConnected');
      });
      it('sets the config and emits an event', async () => {
        await pool.setPlugin(other.address);
        await expect(pool.setPluginConfig(1)).to.emit(pool, 'PluginConfig').withArgs(1);
        expect((await pool.globalState()).pluginConfig).to.eq(1);

        // the config is uint16, so the flags above the first byte must survive
        await expect(pool.setPluginConfig(1023)).to.emit(pool, 'PluginConfig').withArgs(1023);
        expect((await pool.globalState()).pluginConfig).to.eq(1023);
      });
      it('the amount deltas need a hook that returns them', async () => {
        await pool.setPlugin(other.address);
        const AMOUNT_DELTAS = 1 << 10;
        await expect(pool.setPluginConfig(AMOUNT_DELTAS)).to.be.revertedWithCustomError(pool, 'invalidNewPluginConfig');
        // every hook except beforeSwap and afterSwapCalculation
        await expect(pool.setPluginConfig(AMOUNT_DELTAS | (1023 & ~1 & ~(1 << 9) & ~(1 << 7)))).to.be.revertedWithCustomError(
          pool,
          'invalidNewPluginConfig'
        );
        await expect(pool.setPluginConfig(AMOUNT_DELTAS | 1)).to.not.be.reverted;
        await expect(pool.setPluginConfig(AMOUNT_DELTAS | (1 << 9))).to.not.be.reverted;
      });
    });

    describe('#setFee', () => {
      let poolPlugin: MockPoolPlugin;

      beforeEach('create plugin', async () => {
        const MockPoolPluginFactory = await ethers.getContractFactory('MockPoolPlugin');
        poolPlugin = (await MockPoolPluginFactory.deploy(pool)) as any as MockPoolPlugin;
        await pool.setPlugin(poolPlugin);
        await pool.setPluginConfig(255);
      });

      it('if dynamic fee is off, owner can set fee in pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await pool.setPluginConfig(127);
        await expect(pool.setFee(20000)).to.emit(pool, 'Fee').withArgs(20000);
        const { lastFee } = await pool.globalState();
        expect(lastFee).to.eq(20000);
      });

      it('allows the connected plugin to set the static fee until it is replaced', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await pool.setPlugin(other.address);
        await expect(pool.connect(other).setFee(20000)).to.emit(pool, 'Fee').withArgs(20000);
        expect((await pool.globalState()).lastFee).to.eq(20000);
        await pool.setPluginConfig(129);
        await expect(pool.connect(other).setFee(100)).to.be.revertedWithCustomError(pool, 'dynamicFeeActive');
        await pool.setPlugin(poolPlugin);
        await expect(pool.connect(other).setFee(100)).to.be.revertedWithCustomError(pool, 'notAllowed');
        await factory.grantRole(await factory.POOLS_ADMINISTRATOR_ROLE(), other.address);
        await expect(pool.connect(other).setFee(100)).to.emit(pool, 'Fee').withArgs(100);
      });

      it('rejects unauthorized fee changes', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await pool.setPluginConfig(129);
        await expect(pool.connect(other).setFee(20000)).to.be.revertedWithCustomError(pool, 'notAllowed');
      });

      it('if dynamic fee is on, owner can not set fee in pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await pool.setPluginConfig(129);
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await expect(pool.setFee(20000)).to.be.revertedWithCustomError(pool, 'dynamicFeeActive');
      });

      it('the plugin cannot override the swap fee if dynamic fee is disabled', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await pool.setPluginConfig(1);
        await poolPlugin.setDynamicFee(1000);
        await expect(swapExact0For1(expandTo18Decimals(1) / 10n, wallet.address)).to.be.revertedWithCustomError(pool, 'dynamicFeeDisabled');
        await poolPlugin.setDynamicFee(0);
        await expect(swapExact0For1(expandTo18Decimals(1) / 10n, wallet.address)).to.be.not.reverted;
      });

      it('zero dynamic fee is applied', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        expect((await pool.globalState()).lastFee).to.be.gt(0);
        await poolPlugin.setDynamicFee(0);
        await expect(swapExact0For1(expandTo18Decimals(1) / 10n, wallet.address))
          .to.emit(pool, 'SwapFee')
          .withArgs(await swapTarget.getAddress(), 0, 0, 0);
        expect(await pool.totalFeeGrowth0Token()).to.eq(0);
      });

      it('zero dynamic fee is applied to a swap with payment in advance', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await poolPlugin.setDynamicFee(0);
        await expect(swapExact0For1SupportingFee(expandTo18Decimals(1) / 10n, wallet.address))
          .to.emit(pool, 'SwapFee')
          .withArgs(await swapTarget.getAddress(), 0, 0, 0);
        expect(await pool.totalFeeGrowth0Token()).to.eq(0);
      });

      it('dynamic fee cannot be enabled without beforeSwap hook, by the administrator or the plugin', async () => {
        await expect(pool.setPluginConfig(128)).to.be.revertedWithCustomError(pool, 'invalidNewPluginConfig');
        await expect(pool.setPluginConfig(255 & ~1)).to.be.revertedWithCustomError(pool, 'invalidNewPluginConfig');
        await expect(pool.setPluginConfig(129)).to.emit(pool, 'PluginConfig').withArgs(129);

        // the plugin skips the administrator check, not this one
        await pool.setPlugin(other.address);
        await expect(pool.connect(other).setPluginConfig(128)).to.be.revertedWithCustomError(pool, 'invalidNewPluginConfig');
        await expect(pool.connect(other).setPluginConfig(129)).to.emit(pool, 'PluginConfig').withArgs(129);
      });

      it('pool fee is applied to swaps by the plugin if dynamic fee enabled', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await poolPlugin.setDynamicFee(0);
        await token0.transfer(poolPlugin, expandTo18Decimals(1));
        const { lastFee } = await pool.globalState();
        await expect(poolPlugin.swap()).to.emit(pool, 'SwapFee').withArgs(await poolPlugin.getAddress(), lastFee, 0, 0);
        expect(await pool.totalFeeGrowth0Token()).to.be.gt(0);
      });

      it('SwapFee carries the pool fee if dynamic fee disabled', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
        await pool.setPluginConfig(1);
        await poolPlugin.setDynamicFee(0);
        const { lastFee } = await pool.globalState();
        await expect(swapExact0For1(expandTo18Decimals(1) / 10n, wallet.address))
          .to.emit(pool, 'SwapFee')
          .withArgs(await swapTarget.getAddress(), lastFee, 0, 0);
      });

    });

    describe('#sync', () => {
      beforeEach('initialize the pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
      });

      it('cannot call if not plugin', async () => {
        await expect(pool.sync()).to.be.revertedWithCustomError(pool, 'notAllowed');
      });

      it('can call without excess tokens', async () => {
        await pool.setPlugin(wallet);
        const balance0 = await token0.balanceOf(pool);
        const balance1 = await token1.balanceOf(pool);
        const reserves = await pool.getReserves();
        await pool.sync();

        expect(await token0.balanceOf(pool)).to.be.eq(balance0);
        expect(await token1.balanceOf(pool)).to.be.eq(balance1);
        const reservesAfter = await pool.getReserves();
        expect(reserves[0]).to.be.eq(reservesAfter[0]);
        expect(reserves[1]).to.be.eq(reservesAfter[1]);
      });

      it('can sync excess tokens', async () => {
        await pool.setPlugin(wallet);
        await token0.transfer(pool, 100000);
        await token1.transfer(pool, 100000);

        const balance0 = await token0.balanceOf(pool);
        const balance1 = await token1.balanceOf(pool);
        const reserves = await pool.getReserves();
        await pool.sync();

        expect(await token0.balanceOf(pool)).to.be.eq(balance0);
        expect(await token1.balanceOf(pool)).to.be.eq(balance1);
        const reservesAfter = await pool.getReserves();
        expect(reservesAfter[0]).to.be.eq(reserves[0] + 100000n);
        expect(reservesAfter[1]).to.be.eq(reserves[1] + 100000n);
      });
    });

    describe('#skim', () => {
      beforeEach('initialize the pool', async () => {
        await pool.initialize(encodePriceSqrt(1, 1));
        await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
      });

      it('cannot call if not plugin', async () => {
        await expect(pool.skim()).to.be.revertedWithCustomError(pool, 'notAllowed');
      });

      it('can call without excess tokens', async () => {
        await pool.setPlugin(wallet);
        const balance0 = await token0.balanceOf(pool);
        const balance1 = await token1.balanceOf(pool);
        const reserves = await pool.getReserves();
        await expect(pool.skim()).to.not.emit(pool, 'Skim');

        expect(await token0.balanceOf(pool)).to.be.eq(balance0);
        expect(await token1.balanceOf(pool)).to.be.eq(balance1);
        const reservesAfter = await pool.getReserves();
        expect(reserves[0]).to.be.eq(reservesAfter[0]);
        expect(reserves[1]).to.be.eq(reservesAfter[1]);
      });

      it('takes only the excess and leaves the pending community fee, a part of the reserves, to the vault', async () => {
        await pool.setCommunityFee(500);
        await swapExact0For1(expandTo18Decimals(1) / 100n, wallet.address);
        const [pending0, pending1] = await pool.getCommunityFeePending();
        expect(pending0).to.be.gt(0);
        const reserves = await pool.getReserves();
        const excess = 1000n;
        await token0.transfer(pool, excess);

        await pool.setPlugin(wallet);
        await expect(pool.skim()).to.emit(pool, 'Skim').withArgs(wallet.address, excess, 0n);
        expect(await pool.getCommunityFeePending()).to.deep.eq([pending0, pending1]);
        expect(await pool.getReserves()).to.deep.eq(reserves);

        const vault = await ethers.getContractAt('AlgebraCommunityVault', vaultAddress);
        await expect(vault.claimCommunityFees([pool]))
          .to.emit(pool, 'CommunityFeeTransfer')
          .withArgs(vaultAddress, pending0, pending1);
        expect(await pool.getReserves()).to.deep.eq([await token0.balanceOf(pool), await token1.balanceOf(pool)]);
      });

      it('can skim excess tokens', async () => {
        await pool.setPlugin(wallet);
        const amount0 = 1000000n;
        const amount1 = 1000010n;
        await token0.transfer(pool, amount0);
        await token1.transfer(pool, amount1);

        const balance0 = await token0.balanceOf(pool);
        const balance1 = await token1.balanceOf(pool);
        const reserves = await pool.getReserves();

        const walletBalance0Before = await token0.balanceOf(wallet.address);
        const walletBalance1Before = await token1.balanceOf(wallet.address);
        await expect(pool.skim()).to.emit(pool, 'Skim').withArgs(wallet.address, amount0, amount1);

        expect(await token0.balanceOf(pool)).to.be.eq(balance0 - amount0);
        expect(await token1.balanceOf(pool)).to.be.eq(balance1 - amount1);
        const reservesAfter = await pool.getReserves();
        expect(reservesAfter[0]).to.be.eq(reserves[0]);
        expect(reservesAfter[1]).to.be.eq(reserves[1]);

        expect(await token0.balanceOf(wallet.address)).to.be.eq(walletBalance0Before + amount0);
        expect(await token1.balanceOf(wallet.address)).to.be.eq(walletBalance1Before + amount1);
      });

      it('can skim excess token0 only', async () => {
        await pool.setPlugin(wallet);
        const amount0 = 1000000n;
        await token0.transfer(pool, amount0);

        const balance0 = await token0.balanceOf(pool);
        const balance1 = await token1.balanceOf(pool);
        const reserves = await pool.getReserves();

        const walletBalance0Before = await token0.balanceOf(wallet.address);
        const walletBalance1Before = await token1.balanceOf(wallet.address);
        await expect(pool.skim()).to.emit(pool, 'Skim').withArgs(wallet.address, amount0, 0n);

        expect(await token0.balanceOf(pool)).to.be.eq(balance0 - amount0);
        expect(await token1.balanceOf(pool)).to.be.eq(balance1);
        const reservesAfter = await pool.getReserves();
        expect(reservesAfter[0]).to.be.eq(reserves[0]);
        expect(reservesAfter[1]).to.be.eq(reserves[1]);

        expect(await token0.balanceOf(wallet.address)).to.be.eq(walletBalance0Before + amount0);
        expect(await token1.balanceOf(wallet.address)).to.be.eq(walletBalance1Before);
      });
    });

    it('can skim excess token1 only', async () => {
      await pool.setPlugin(wallet);
      const amount1 = 1000010n;
      await token1.transfer(pool, amount1);

      const balance0 = await token0.balanceOf(pool);
      const balance1 = await token1.balanceOf(pool);
      const reserves = await pool.getReserves();

      const walletBalance0Before = await token0.balanceOf(wallet.address);
      const walletBalance1Before = await token1.balanceOf(wallet.address);
      await expect(pool.skim()).to.emit(pool, 'Skim').withArgs(wallet.address, 0n, amount1);

      expect(await token0.balanceOf(pool)).to.be.eq(balance0);
      expect(await token1.balanceOf(pool)).to.be.eq(balance1 - amount1);
      const reservesAfter = await pool.getReserves();
      expect(reservesAfter[0]).to.be.eq(reserves[0]);
      expect(reservesAfter[1]).to.be.eq(reserves[1]);

      expect(await token0.balanceOf(wallet.address)).to.be.eq(walletBalance0Before);
      expect(await token1.balanceOf(wallet.address)).to.be.eq(walletBalance1Before + amount1);
    });
  });

  describe('#lock', () => {
    beforeEach('initialize the pool', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
    });

    it('cannot reenter from swap callback', async () => {
      const reentrant = (await (
        await ethers.getContractFactory('TestAlgebraReentrantCallee')
      ).deploy()) as any as TestAlgebraReentrantCallee;

      await pool.setPlugin(reentrant);
      await pool.setCommunityVault(reentrant);
      await factory.grantRole(await factory.POOLS_ADMINISTRATOR_ROLE(), reentrant);
      // the tests happen in solidity
      await expect(reentrant.swapToReenter(pool)).to.be.revertedWith('Unable to reenter');
    });
  });

  describe('fees and reserves overflow scenarios', async () => {
    it('up to max uint 128 - 1', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      const [reserve0before, reserve1before] = await pool.getReserves();

      await flash(0, 0, wallet.address, MaxUint128 - 1n, MaxUint128 - 1n);

      await pool.burn(minTick, maxTick, 0, '0x');
      const [totalFeeGrowth0Token, totalFeeGrowth1Token] = await Promise.all([
        pool.totalFeeGrowth0Token(),
        pool.totalFeeGrowth1Token(),
      ]);
      // all 1s in first 128 bits
      expect(totalFeeGrowth0Token).to.eq((MaxUint128 << 128n) - (reserve0before << 128n));
      expect(totalFeeGrowth1Token).to.eq((MaxUint128 << 128n) - (reserve1before << 128n));
      const { amount0, amount1 } = await pool.collect.staticCall(
        wallet.address,
        minTick,
        maxTick,
        MaxUint128,
        MaxUint128
      );
      expect(amount0).to.eq(MaxUint128 - 1n);
      expect(amount1).to.eq(MaxUint128 - 1n);
    });

    it('both reserves overflow max uint 128', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      const [reserve0before, reserve1before] = await pool.getReserves();

      const vaultBefore = [await token0.balanceOf(vaultAddress), await token1.balanceOf(vaultAddress)];
      await flash(0, 0, wallet.address, MaxUint128, MaxUint128);
      await flash(0, 0, wallet.address, 1, 1);

      await pool.burn(minTick, maxTick, 0, '0x');
      // what the pool holds over max uint 128 goes to the vault
      expect(await token0.balanceOf(pool)).to.eq(MaxUint128);
      expect(await token0.balanceOf(vaultAddress)).to.eq(vaultBefore[0] + reserve0before + 1n);
      expect(await token1.balanceOf(pool)).to.eq(MaxUint128);
      expect(await token1.balanceOf(vaultAddress)).to.eq(vaultBefore[1] + reserve1before + 1n);
      const [totalFeeGrowth0Token, totalFeeGrowth1Token] = await Promise.all([
        pool.totalFeeGrowth0Token(),
        pool.totalFeeGrowth1Token(),
      ]);
      // all 1s in first 128 bits
      expect(totalFeeGrowth0Token).to.eq((MaxUint128 << 128n) - (reserve0before << 128n));
      expect(totalFeeGrowth1Token).to.eq((MaxUint128 << 128n) - (reserve1before << 128n));
      const { amount0, amount1 } = await pool.collect.staticCall(
        wallet.address,
        minTick,
        maxTick,
        MaxUint128,
        MaxUint128
      );
      // fees burned
      expect(amount0).to.eq(MaxUint128 - 1n);
      expect(amount1).to.eq(MaxUint128 - 1n);
    });

    it('reserve0 overflow max uint 128', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      const [reserve0before] = await pool.getReserves();

      const vaultBefore = [await token0.balanceOf(vaultAddress), await token1.balanceOf(vaultAddress)];
      await flash(0, 0, wallet.address, MaxUint128, 0);
      await flash(0, 0, wallet.address, 1, 0);

      await pool.burn(minTick, maxTick, 0, '0x');
      // what the pool holds over max uint 128 goes to the vault
      expect(await token0.balanceOf(pool)).to.eq(MaxUint128);
      expect(await token0.balanceOf(vaultAddress)).to.eq(vaultBefore[0] + reserve0before + 1n);
      expect(await token1.balanceOf(vaultAddress)).to.eq(vaultBefore[1]);
      const [totalFeeGrowth0Token, totalFeeGrowth1Token] = await Promise.all([
        pool.totalFeeGrowth0Token(),
        pool.totalFeeGrowth1Token(),
      ]);
      // all 1s in first 128 bits
      expect(totalFeeGrowth0Token).to.eq((MaxUint128 << 128n) - (reserve0before << 128n));
      expect(totalFeeGrowth1Token).to.eq(0);
      const { amount0, amount1 } = await pool.collect.staticCall(
        wallet.address,
        minTick,
        maxTick,
        MaxUint128,
        MaxUint128
      );
      // fees burned
      expect(amount0).to.eq(MaxUint128 - 1n);
      expect(amount1).to.eq(0);
    });

    it('reserve1 overflow max uint 128', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      const [, reserve1before] = await pool.getReserves();

      const vaultBefore = [await token0.balanceOf(vaultAddress), await token1.balanceOf(vaultAddress)];
      await flash(0, 0, wallet.address, 0, MaxUint128);
      await flash(0, 0, wallet.address, 0, 1);

      await pool.burn(minTick, maxTick, 0, '0x');
      // what the pool holds over max uint 128 goes to the vault
      expect(await token0.balanceOf(vaultAddress)).to.eq(vaultBefore[0]);
      expect(await token1.balanceOf(pool)).to.eq(MaxUint128);
      expect(await token1.balanceOf(vaultAddress)).to.eq(vaultBefore[1] + reserve1before + 1n);
      const [totalFeeGrowth0Token, totalFeeGrowth1Token] = await Promise.all([
        pool.totalFeeGrowth0Token(),
        pool.totalFeeGrowth1Token(),
      ]);
      // all 1s in first 128 bits
      expect(totalFeeGrowth0Token).to.eq(0);
      expect(totalFeeGrowth1Token).to.eq((MaxUint128 << 128n) - (reserve1before << 128n));
      const { amount0, amount1 } = await pool.collect.staticCall(
        wallet.address,
        minTick,
        maxTick,
        MaxUint128,
        MaxUint128
      );
      // fees burned
      expect(amount0).to.eq(0);
      expect(amount1).to.eq(MaxUint128 - 1n);
    });

    it('burns what the pool holds over max uint 128 when there is no vault', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      await pool.setCommunityVault(ZeroAddress);
      const [reserve0before] = await pool.getReserves();
      const burnedBefore = await token0.balanceOf(ZeroAddress);

      await flash(0, 0, wallet.address, MaxUint128, 0);
      await flash(0, 0, wallet.address, 1, 0);
      await pool.burn(minTick, maxTick, 0, '0x');

      // the test token accepts the zero address, so the pool keeps working
      expect(await token0.balanceOf(pool)).to.eq(MaxUint128);
      expect(await token0.balanceOf(ZeroAddress)).to.eq(burnedBefore + reserve0before + 1n);
      expect((await pool.getReserves())[0]).to.eq(MaxUint128);
    });

    it('overflow max uint 128 after poke burns fees owed to 0', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      await flash(0, 0, wallet.address, MaxUint128, MaxUint128);
      await pool.burn(minTick, maxTick, 0, '0x');
      await flash(0, 0, wallet.address, 1, 1);
      await pool.burn(minTick, maxTick, 0, '0x');

      const { amount0, amount1 } = await pool.collect.staticCall(
        wallet.address,
        minTick,
        maxTick,
        MaxUint128,
        MaxUint128
      );
      // fees burned
      expect(amount0).to.eq(MaxUint128 - 1n);
      expect(amount1).to.eq(MaxUint128 - 1n);
    });

    it('two positions at the same snapshot', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      await mint(other.address, minTick, maxTick, 1);
      const [reserve0before] = await pool.getReserves();
      await flash(0, 0, wallet.address, MaxUint128, 0);
      await flash(0, 0, wallet.address, MaxUint128, 0);
      await pool.burn(minTick, maxTick, 0, '0x');
      const totalFeeGrowth0Token = await pool.totalFeeGrowth0Token();
      expect(totalFeeGrowth0Token).to.eq(((MaxUint128 << 128n) - (reserve0before << 128n)) / 2n);
      await flash(0, 0, wallet.address, 2, 0);
      await pool.burn(minTick, maxTick, 0, '0x');
      await pool.connect(other).burn(minTick, maxTick, 0, '0x');
      let { amount0 } = await pool.collect.staticCall(wallet.address, minTick, maxTick, MaxUint128, MaxUint128);
      expect(amount0, 'amount0 of wallet').to.eq(MaxUint128 / 2n - 1n);
      ({ amount0 } = await pool
        .connect(other)
        .collect.staticCall(other.address, minTick, maxTick, MaxUint128, MaxUint128));
      expect(amount0, 'amount0 of other').to.eq(MaxUint128 / 2n - 1n);
    });

    it('two positions 1 wei of fees apart', async () => {
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, 1);
      await flash(0, 0, wallet.address, 1, 0);
      await mint(other.address, minTick, maxTick, 1);
      const totalFeeGrowth0TokenBefore = await pool.totalFeeGrowth0Token();
      await flash(0, 0, wallet.address, MaxUint128, 0);
      await flash(0, 0, wallet.address, MaxUint128, 0);
      await pool.burn(minTick, maxTick, 0, '0x');
      const totalFeeGrowth0Token = await pool.totalFeeGrowth0Token();
      expect(totalFeeGrowth0Token).to.eq(totalFeeGrowth0TokenBefore + ((MaxUint128 - 3n) << 128n) / 2n);
      await flash(0, 0, wallet.address, 2, 0);
      await pool.burn(minTick, maxTick, 0, '0x');
      await pool.connect(other).burn(minTick, maxTick, 0, '0x');
      let { amount0 } = await pool.collect.staticCall(wallet.address, minTick, maxTick, MaxUint128, MaxUint128);
      expect(amount0, 'amount0 of wallet').to.eq(MaxUint128 / 2n);
      ({ amount0 } = await pool
        .connect(other)
        .collect.staticCall(other.address, minTick, maxTick, MaxUint128, MaxUint128));
      expect(amount0, 'amount0 of other').to.eq(MaxUint128 / 2n - 1n);
    });
  });

  describe('swap underpayment tests', () => {
    let underpay: TestAlgebraSwapPay;
    beforeEach('deploy swap test', async () => {
      const underpayFactory = await ethers.getContractFactory('TestAlgebraSwapPay');
      underpay = (await underpayFactory.deploy()) as any as TestAlgebraSwapPay;
      await token0.approve(underpay, MaxUint256);
      await token1.approve(underpay, MaxUint256);
      await pool.initialize(encodePriceSqrt(1, 1));
      await mint(wallet.address, minTick, maxTick, expandTo18Decimals(1));
    });
    it('swap 0 tokens', async () => {
      await expect(
        underpay.swap(pool, wallet.address, true, MIN_SQRT_RATIO + 1n, 0, 1, 0)
      ).to.be.revertedWithCustomError(pool, 'zeroAmountRequired');
    });

    it('zero for one: underpaying or paying in the wrong token reverts', async () => {
      for (const [label, amount, pay0, pay1] of [
        ['exact in, underpaid', 1000, 1, 0],
        ['exact in, wrong token', 1000, 0, 2000],
        ['exact out, underpaid', -1000, 1, 0],
        ['exact out, wrong token', -1000, 0, 2000],
      ] as [string, number, number, number][]) {
        await expect(
          underpay.swap(pool, wallet.address, true, MIN_SQRT_RATIO + 1n, amount, pay0, pay1),
          label
        ).to.be.revertedWithCustomError(pool, 'insufficientInputAmount');
      }
    });
    it('paying nothing reverts in both directions, supporting fee on transfer', async () => {
      await expect(
        underpay.swapSupportingFee(pool, wallet.address, true, MIN_SQRT_RATIO + 1n, 1000, 0, 0)
      ).to.be.revertedWithCustomError(pool, 'insufficientInputAmount');
      await expect(
        underpay.swapSupportingFee(pool, wallet.address, false, MAX_SQRT_RATIO - 1n, 1000, 0, 0)
      ).to.be.revertedWithCustomError(pool, 'insufficientInputAmount');
    });
    it('a partial payment is accepted in both directions, supporting fee on transfer', async () => {
      await expect(underpay.swapSupportingFee(pool, wallet.address, true, MIN_SQRT_RATIO + 1n, 1000, 900, 0)).to.be.not
        .reverted;
      await expect(underpay.swapSupportingFee(pool, wallet.address, false, MAX_SQRT_RATIO - 1n, 1000, 0, 990)).to.be.not
        .reverted;
    });

    it('zero for one: overpaying is accepted, exact in and exact out', async () => {
      await expect(underpay.swap(pool, wallet.address, true, MIN_SQRT_RATIO + 1n, 1000, 2000, 0)).to.not.be.reverted;
      await expect(underpay.swap(pool, wallet.address, true, MIN_SQRT_RATIO + 1n, -1000, 2000, 0)).to.not.be.reverted;
    });

    it('one for zero: underpaying or paying in the wrong token reverts', async () => {
      for (const [label, amount, pay0, pay1] of [
        ['exact in, underpaid', 1000, 0, 1],
        ['exact in, wrong token', 1000, 2000, 0],
        ['exact out, underpaid', -1000, 0, 1],
        ['exact out, wrong token', -1000, 2000, 0],
      ] as [string, number, number, number][]) {
        await expect(
          underpay.swap(pool, wallet.address, false, MAX_SQRT_RATIO - 1n, amount, pay0, pay1),
          label
        ).to.be.revertedWithCustomError(pool, 'insufficientInputAmount');
      }
    });

    it('one for zero: overpaying is accepted, exact in and exact out', async () => {
      await expect(underpay.swap(pool, wallet.address, false, MAX_SQRT_RATIO - 1n, 1000, 0, 2000)).to.not.be.reverted;
      await expect(underpay.swap(pool, wallet.address, false, MAX_SQRT_RATIO - 1n, -1000, 0, 2000)).to.not.be.reverted;
    });
  });
});

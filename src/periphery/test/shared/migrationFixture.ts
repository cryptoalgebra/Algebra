import { ethers } from 'hardhat';
import { MaxUint256 } from 'ethers';
import { v2FactoryFixture } from './externalFixtures';
import completeFixture from './completeFixture';
import { sortedTokens } from './tokenSort';
import { getMaxTick, getMinTick } from './ticks';
import { ZERO_ADDRESS } from './constants';
import { encodePriceSqrt } from './encodePriceSqrt';
import { IUniswapV2Pair__factory, V3Migrator__factory } from '../../typechain';

export async function migrationFixture() {
  const [wallet] = await ethers.getSigners();
  const {
    factory: factoryV3,
    tokens: [token],
    nft,
    wnative,
  } = await completeFixture();
  const { factory: factoryV2 } = await v2FactoryFixture();
  await token.approve(factoryV2, MaxUint256);
  await wnative.deposit({ value: 10000 });
  await wnative.approve(nft, MaxUint256);
  const migrator = await new V3Migrator__factory(wallet).deploy(
    factoryV3,
    wnative,
    nft,
    await factoryV3.poolDeployer(),
  );
  await factoryV2.createPair(token, wnative);
  const pair = IUniswapV2Pair__factory.connect(await factoryV2.getPair(token, wnative), wallet);
  await token.transfer(pair, 10000);
  await wnative.transfer(pair, 10000);
  await pair.mint(wallet.address);
  const expectedLiquidity = 10000 - 1000;
  async function migrationParams() {
    const [token0, token1] = await sortedTokens(wnative, token);
    return {
      pair: await pair.getAddress(),
      liquidityToMigrate: expectedLiquidity,
      percentageToMigrate: 100,
      token0: await token0.getAddress(),
      token1: await token1.getAddress(),
      deployer: ZERO_ADDRESS,
      tickLower: getMinTick(60),
      tickUpper: getMaxTick(60),
      amount0Min: 9000,
      amount1Min: 9000,
      recipient: wallet.address,
      deadline: 1,
      refundAsNative: false,
    };
  }

  async function migrationCalls() {
    const params = await migrationParams();
    return [
      migrator.interface.encodeFunctionData('createAndInitializePoolIfNecessary', [
        params.token0,
        params.token1,
        params.deployer,
        encodePriceSqrt(1, 1),
        '0x',
      ]),
      migrator.interface.encodeFunctionData('migrate', [params]),
    ];
  }

  return {
    wallet,
    factoryV2,
    factoryV3,
    token,
    wnative,
    nft,
    migrator,
    pair,
    expectedLiquidity,
    migrationParams,
    migrationCalls,
  };
}

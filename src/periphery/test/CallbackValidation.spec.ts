import { Contract, Wallet, MaxUint256 } from 'ethers';
import { ethers } from 'hardhat';
import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import completeFixture from './shared/completeFixture';
import { expect } from './shared/expect';
import { TestERC20, TestCallbackValidation } from '../typechain';

describe('CallbackValidation', () => {
  let nonpairAddr: Wallet;

  let callbackValidationFixture: () => Promise<{
    callbackValidation: TestCallbackValidation;
    tokens: [TestERC20, TestERC20];
    factory: any;
  }>;

  let callbackValidation: TestCallbackValidation;
  let tokens: [TestERC20, TestERC20];
  let factory: Contract;

  before('create fixture loader', async () => {
    [nonpairAddr] = await (ethers as any).getSigners();
    callbackValidationFixture = async () => {
      const { factory: _factory } = await loadFixture(completeFixture);
      const tokenFactory = await ethers.getContractFactory('TestERC20');
      const callbackValidationFactory = await ethers.getContractFactory('TestCallbackValidation');
      const _tokens: [TestERC20, TestERC20] = [
        (await tokenFactory.deploy(MaxUint256 / 2n)) as any as TestERC20, // do not use maxu256 to avoid overflowing
        (await tokenFactory.deploy(MaxUint256 / 2n)) as any as TestERC20,
      ];
      const _callbackValidation = (await callbackValidationFactory.deploy()) as any as TestCallbackValidation;

      return {
        tokens: _tokens,
        callbackValidation: _callbackValidation,
        factory: _factory,
      };
    };
  });

  beforeEach('load fixture', async () => {
    ({ callbackValidation, tokens, factory } = await loadFixture(callbackValidationFixture));
  });

  it('reverts when called from an address other than the associated AlgebraPool', async () => {
    await expect(
      callbackValidation
        .connect(nonpairAddr)
        .verifyCallback(await factory.poolDeployer(), await tokens[0].getAddress(), await tokens[1].getAddress(), 0)
    ).to.be.revertedWith('Invalid caller of callback');
  });

  it('only accepts the selected nonce for a pair', async () => {
    const [a, b] = await Promise.all(tokens.map(t => t.getAddress()));
    await factory.createPool(a, b, '0x');
    await factory.createPool(a, b, '0x');
    const pool = await factory.poolByNonce(a, b, 1);
    const deployer = await factory.poolDeployer();
    const signer = await ethers.getImpersonatedSigner(pool);
    try {
      expect(await callbackValidation.connect(signer).verifyCallback(deployer, b, a, 1)).to.eq(pool);
      await expect(callbackValidation.connect(signer).verifyCallback(deployer, a, b, 0)).to.be.revertedWith('Invalid caller of callback');
    } finally {
      await ethers.provider.send('hardhat_stopImpersonatingAccount', [pool]);
    }
  });
});

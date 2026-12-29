import { ethers } from 'hardhat';
import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import type { TwoHopPath } from './shared/completeFixture';

import { expect } from './shared/expect';

import { PathTest } from '../typechain';
import { decodePath, encodePath } from './shared/path';

import snapshotGasCost from './shared/snapshotGasCost';

describe('Path', () => {
  let path: PathTest;

  const route: TwoHopPath = [
    '0x5FC8d32690cc91D4c39d9d3abcBD16989F875707',
    0n,
    '0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9',
    1n,
    '0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9',
  ];

  const pathTestFixture = async () => {
    const pathTestFactory = await ethers.getContractFactory('PathTest');
    return (await pathTestFactory.deploy()) as any as PathTest;
  };

  beforeEach('deploy PathTest', async () => {
    path = await loadFixture(pathTestFixture);
  });

  it('packs each token and nonce into 20 bytes in both directions', () => {
    const [a, , b, , c] = route;
    const expected = ethers.concat([a, ethers.toBeHex(0, 20), b, ethers.toBeHex(1, 20), c]);
    expect(encodePath(route)).to.eq(expected);
    expect(decodePath(expected)).to.deep.eq(route);
    const reverse = route.slice().reverse();
    expect(decodePath(encodePath(reverse))).to.deep.eq(reverse);
  });

  it('preserves all 160 bits of the nonce', async () => {
    const nonce = (1n << 160n) - 1n;
    const encoded = encodePath([route[0], nonce, route[2]]);
    expect(ethers.dataLength(encoded)).to.eq(60);
    expect((await path.decodeFirstPool(encoded)).poolNonce).to.eq(nonce);
    expect(decodePath(encoded)).to.deep.eq([route[0], nonce, route[2]]);
    expect(() => encodePath([route[0], nonce + 1n, route[2]])).to.throw();
  });

  describe('truncated paths', () => {
    it('getFirstPool reverts when the path is shorter than one pool', async () => {
      await expect(
        path.getFirstPool(ethers.dataSlice(encodePath(route), 0, 40))
      ).to.be.revertedWith('slice_outOfBounds');
    });

    it('decodeFirstPool reverts when the path is shorter than one pool', async () => {
      await expect(path.decodeFirstPool(route[0])).to.be.revertedWith('toAddress_outOfBounds');
    });
  });

  describe('#hasMultiplePools / #decodeFirstPool / #skipToken / #getFirstPool', () => {
    const encodedPath = encodePath(route);

    it('works on first pool', async () => {
      expect(await path.hasMultiplePools(encodedPath)).to.be.true;

      const firstPool = await path.decodeFirstPool(encodedPath);
      expect(firstPool.tokenA).to.be.eq(route[0]);
      expect(firstPool.poolNonce).to.be.eq(route[1]);
      expect(firstPool.tokenB).to.be.eq(route[2]);

      expect(await path.decodeFirstPool(await path.getFirstPool(encodedPath))).to.deep.eq(firstPool);
    });

    const offset = 20;

    it('skips 1 item', async () => {
      const skipped = await path.skipToken(encodedPath);
      expect(skipped).to.be.eq('0x' + encodedPath.slice(2 + offset * 4));

      expect(await path.hasMultiplePools(skipped)).to.be.false;

      const { tokenA, poolNonce, tokenB } = await path.decodeFirstPool(skipped);
      expect(tokenA).to.be.eq(route[2]);
      expect(poolNonce).to.be.eq(route[3]);
      expect(tokenB).to.be.eq(route[4]);
    });
  });

  it('gas cost [ @skip-on-coverage ]', async () => {
    await snapshotGasCost(path.getGasCostOfDecodeFirstPool(encodePath([route[0], route[1], route[2]])));
  });
});

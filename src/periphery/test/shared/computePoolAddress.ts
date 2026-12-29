import { bytecode } from '@cryptoalgebra/integral-core/artifacts/contracts/AlgebraPool.sol/AlgebraPool.json';
import { keccak256, getCreate2Address, AbiCoder, BigNumberish } from 'ethers';

export const POOL_BYTECODE_HASH = keccak256(bytecode);

export function computePoolAddress(poolDeployer: string, [tokenA, tokenB]: [string, string]): string {
  return computePoolAddressByNonce(poolDeployer, [tokenA, 0, tokenB]);
}

export function computePoolAddressByNonce(
  poolDeployer: string,
  [tokenA, poolNonce, tokenB]: [string, BigNumberish, string],
): string {
  const [token0, token1] = tokenA.toLowerCase() < tokenB.toLowerCase() ? [tokenA, tokenB] : [tokenB, tokenA];
  const encoded = AbiCoder.defaultAbiCoder().encode(['uint160', 'address', 'address'], [poolNonce, token0, token1]);
  return getCreate2Address(poolDeployer, keccak256(encoded), POOL_BYTECODE_HASH);
}

import { dataLength, dataSlice, getAddress, solidityPacked } from 'ethers';

const FIELD_SIZE = 20;

export function encodePath(path: (string | bigint)[]): string {
  if (path.length < 3 || path.length % 2 === 0) throw new Error('Invalid swap path');
  return solidityPacked(path.map((_, i) => (i % 2 === 0 ? 'address' : 'uint160')), path);
}

export function decodePath(path: string): (string | bigint)[] {
  const count = dataLength(path) / FIELD_SIZE;
  if (count < 3 || count % 2 !== 1) throw new Error('Invalid swap path');
  return Array.from({ length: count }, (_, i) => {
    const field = dataSlice(path, i * FIELD_SIZE, (i + 1) * FIELD_SIZE);
    return i % 2 === 0 ? getAddress(field) : BigInt(field);
  });
}

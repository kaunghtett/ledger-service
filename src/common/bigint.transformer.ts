import type { ValueTransformer } from 'typeorm';

/** The pg driver returns bigint columns as strings. Money must never pass through a JS number. */
export const bigintTransformer: ValueTransformer = {
  to: (value?: bigint) => value?.toString(),
  from: (value: string) => BigInt(value),
};

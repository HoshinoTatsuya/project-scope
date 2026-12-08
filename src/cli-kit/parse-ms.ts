import { CliUsageError } from './cli-usage.error';

/** Milliseconds as plain decimal digits (no `5s`, `1e3`, `-1`, `0x10`) within [min, max]. */
export function parseMs(flag: string, value: string, min: number, max: number): number {
  const number = /^[0-9]{1,10}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new CliUsageError(`${flag} takes milliseconds as an integer from ${min} to ${max}`);
  }
  return number;
}

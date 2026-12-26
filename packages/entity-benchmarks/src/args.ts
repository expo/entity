export const DEFAULT_TIME_MS = '250';

export function parsePositiveInteger(flag: string, value: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(
      `${flag} must be a positive integer, but got ${JSON.stringify(value)}. For example, pass "${flag} 5".`,
    );
  }
  return number;
}

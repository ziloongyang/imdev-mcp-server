import type { SdkVersion } from '../types/index.js';

export const SDK_VERSION_INPUT_VALUES = ['4.x', '5.x', '4', '5', 'v4', 'v5', 'sdk4', 'sdk5'] as const;

const SDK_VERSION_ALIASES = new Map<string, SdkVersion>([
  ['4.x', '4.x'],
  ['4', '4.x'],
  ['v4', '4.x'],
  ['sdk4', '4.x'],
  ['5.x', '5.x'],
  ['5', '5.x'],
  ['v5', '5.x'],
  ['sdk5', '5.x'],
]);

export function normalizeSdkVersion(value: string): SdkVersion | string {
  const normalized = value.trim().toLowerCase();
  return SDK_VERSION_ALIASES.get(normalized) || normalized;
}

export function normalizeSdkVersionInArgs<T>(args: T): T {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const record = args as Record<string, unknown>;
  if (typeof record.sdkVersion !== 'string') return args;
  const sdkVersion = normalizeSdkVersion(record.sdkVersion);
  return sdkVersion === record.sdkVersion ? args : { ...record, sdkVersion } as T;
}

export function detectSdkVersion(query: string): SdkVersion | undefined {
  const match = query.match(/(?:sdk\s*|v\s*)([45])(?:\.\d+|\.x|x)?\b|\b([45])(?:\.x|\.\d+)\b/i);
  const major = match?.[1] || match?.[2];
  return major ? `${major}.x` as SdkVersion : undefined;
}

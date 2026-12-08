export const MINIMUM_NODE_MAJOR = 24;
export const NODE_TOO_OLD_EXIT_CODE = 69;
export const NODE_REQUIREMENT_MESSAGE =
  "Bakery worker needs Node.js 24 or newer: install it from nodejs.org and run setup again";

export function meetsNodeRequirement(version: string): boolean {
  const major = /^v?(\d{1,4})\./.exec(version)?.[1];
  return major !== undefined && Number(major) >= MINIMUM_NODE_MAJOR;
}

import { resolve4, resolve6 } from "node:dns/promises";

export async function resolveHostAddresses(
  host: string,
): Promise<readonly string[]> {
  const answers = await Promise.all([
    resolveQuietly(resolve4, host),
    resolveQuietly(resolve6, host),
  ]);
  return answers.flat();
}

async function resolveQuietly(
  resolve: (host: string) => Promise<readonly string[]>,
  host: string,
): Promise<readonly string[]> {
  try {
    return await resolve(host);
  } catch {
    return [];
  }
}

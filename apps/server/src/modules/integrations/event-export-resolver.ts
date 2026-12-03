import { resolve4, resolve6 } from "node:dns/promises";
import { isIP } from "node:net";

export async function resolveHostAddresses(
  host: string,
): Promise<readonly string[]> {
  const literal = host.startsWith("[") && host.endsWith("]")
    ? host.slice(1, -1)
    : host;
  if (isIP(literal) !== 0) return [literal];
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

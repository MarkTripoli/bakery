export function isWorkerBehind(
  workerVersion: string | null,
  serverVersion: string | null,
): boolean {
  return serverVersion !== null && workerVersion !== serverVersion;
}

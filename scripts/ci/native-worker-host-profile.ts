export const HOST_PROFILE_SKIP_REASON = "host lacks the bakery-server profile";

export class HostProfileMissing extends Error {
  constructor() {
    super(HOST_PROFILE_SKIP_REASON);
  }
}

export function isHostProfileMissing(
  exitCode: number,
  output: string,
): boolean {
  return exitCode === 70 &&
    output.includes("EXEC_BOUNDARY_UNAVAILABLE:") &&
    output.includes("this host restricts user namespaces");
}

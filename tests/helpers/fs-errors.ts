export function isNotFound(error: unknown): boolean {
  return error instanceof Error &&
    (error as NodeJS.ErrnoException).code === "ENOENT";
}

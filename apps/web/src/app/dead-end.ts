export function leaveDeadEnd<const T extends object>(
  options: T,
): T & { readonly replace: true } {
  return { ...options, replace: true };
}

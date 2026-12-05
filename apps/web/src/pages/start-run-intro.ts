export function startRunIntro(
  previousRun: boolean,
): "tasks.startRun.empty" | null {
  return previousRun ? null : "tasks.startRun.empty";
}

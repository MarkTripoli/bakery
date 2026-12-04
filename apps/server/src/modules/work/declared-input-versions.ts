export const DECLARED_ARTIFACT_VERSION_KEY = "artifactVersionId";

export function declaredArtifactVersionIds(inputs: unknown): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    for (
      const [key, child] of Object.entries(value as Record<string, unknown>)
    ) {
      if (key === DECLARED_ARTIFACT_VERSION_KEY && typeof child === "string") {
        if (!seen.has(child)) {
          seen.add(child);
          ids.push(child);
        }
        continue;
      }
      walk(child);
    }
  };
  walk(inputs);
  return ids;
}

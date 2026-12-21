const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export type ArtifactLabel = Readonly<{
  primary: string;
  secondary: string | null;
}>;

function sentenceCase(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function wordsBefore(name: string): string {
  const stem = name.replace(UUID, "").replace(/\.[a-z0-9]+$/i, "");
  return stem.replace(/[-_.]+/g, " ").trim();
}

export function artifactLabel(
  name: string,
  kind: string,
  stepTitle?: string,
): ArtifactLabel {
  if (stepTitle !== undefined && stepTitle !== name) {
    return { primary: stepTitle, secondary: name };
  }
  if (!UUID.test(name)) return { primary: name, secondary: null };
  const words = wordsBefore(name);
  return {
    primary: words === "" ? kind : sentenceCase(words),
    secondary: name,
  };
}

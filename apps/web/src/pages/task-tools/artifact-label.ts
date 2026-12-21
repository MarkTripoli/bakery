const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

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
): string {
  if (stepTitle !== undefined && stepTitle !== name) return stepTitle;
  if (!UUID.test(name)) return name;
  const words = wordsBefore(name);
  return words === "" ? kind : sentenceCase(words);
}

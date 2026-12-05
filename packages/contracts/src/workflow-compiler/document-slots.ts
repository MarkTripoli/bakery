export const DOCUMENT_OUTPUT_ACTIONS: readonly string[] = Object.freeze([
  "agent.freeform",
  "tool.call",
]);

export const SERVER_WRITTEN_DOCUMENTS: ReadonlyMap<string, string> = new Map([
  ["review.independent", "bakery-review-record"],
  ["harness.repair", "bakery-repair-receipt"],
]);

export function documentOutputSlot(
  action: string,
  declared:
    | readonly Readonly<{ name: string; kind?: string | undefined }>[]
    | undefined,
): string | undefined {
  if (declared === undefined || declared.length !== 1) return undefined;
  const { name, kind } = declared[0]!;
  if (DOCUMENT_OUTPUT_ACTIONS.includes(action)) return name;
  const written = SERVER_WRITTEN_DOCUMENTS.get(action);
  return written !== undefined && written === kind ? name : undefined;
}

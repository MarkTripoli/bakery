export type TaskTargetFile = Readonly<{
  fileId: string;
  versionId: string;
}>;

export type TaskTargetSearch = Readonly<{
  file?: string;
  version?: string;
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuid(value: unknown): string | undefined {
  return typeof value === "string" && UUID.test(value) ? value : undefined;
}

export function taskTargetSearch(
  search: Record<string, unknown>,
): TaskTargetSearch {
  const file = uuid(search.file);
  const version = uuid(search.version);
  return file !== undefined && version !== undefined ? { file, version } : {};
}

export function taskTargetOf(
  search: TaskTargetSearch,
): TaskTargetFile | undefined {
  return search.file !== undefined && search.version !== undefined
    ? { fileId: search.file, versionId: search.version }
    : undefined;
}

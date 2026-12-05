export type TaskTargetFile = Readonly<{
  fileId: string;
  versionId: string;
  from?: string;
}>;

export type TaskTargetSearch = Readonly<{
  file?: string;
  version?: string;
  from?: string;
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
  const from = uuid(search.from);
  if (file === undefined || version === undefined) return {};
  return from === undefined ? { file, version } : { file, version, from };
}

export function taskTargetOf(
  search: TaskTargetSearch,
): TaskTargetFile | undefined {
  return search.file !== undefined && search.version !== undefined
    ? {
      fileId: search.file,
      versionId: search.version,
      ...(search.from === undefined ? {} : { from: search.from }),
    }
    : undefined;
}

import type {
  ApiResult,
  BakeryApiClient,
  TaskResponse,
} from "../../api/client.ts";
import {
  nameKey,
  numberedName,
  shortenedName,
  type Uploads,
} from "../files/uploads.ts";

export const MAX_ATTACHMENTS = 10;
const ARTIFACT_NAME_LIMIT = 200;

export type AttachedFile = Readonly<{
  blobId: string;
  name: string;
  mediaType: string;
}>;

export function attachedFiles(uploads: Uploads): readonly AttachedFile[] {
  return uploads.snapshot().flatMap(({ name, state }) =>
    state.step === "uploaded"
      ? [{ name, blobId: state.blobId, mediaType: state.mediaType }]
      : []
  );
}

export function distinctNames(names: readonly string[]): readonly string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    let candidate = shortenedName(name, ARTIFACT_NAME_LIMIT);
    for (let number = 2; taken.has(nameKey(candidate)); number += 1) {
      candidate = numberedName(name, number, ARTIFACT_NAME_LIMIT);
    }
    taken.add(nameKey(candidate));
    return candidate;
  });
}

export async function publishAttachments(
  files: Pick<BakeryApiClient["files"], "createArtifact" | "publishUpload">,
  options: Readonly<{
    organizationId: string;
    taskId: TaskResponse["id"];
    intent: string;
    attached: readonly AttachedFile[];
  }>,
): Promise<ApiResult<readonly string[]>> {
  const { organizationId, taskId, intent, attached } = options;
  const names = distinctNames(attached.map((file) => file.name));
  const versionIds: string[] = [];
  for (const [index, file] of attached.entries()) {
    const key = `${intent}:attachment:${index}`;
    const created = await files.createArtifact(organizationId, {
      taskId,
      artifactType: "attachment",
      name: names[index],
    }, { idempotencyKey: key });
    if (!created.ok) return created;
    const published = await files.publishUpload(organizationId, {
      id: created.data.id,
      contentType: file.mediaType,
      blobId: file.blobId,
      metadata: {},
    }, {
      idempotencyKey: `${key}:version`,
      version: created.data.version,
    });
    if (!published.ok) return published;
    versionIds.push(published.data.id);
  }
  return { ok: true, data: versionIds };
}

import type { BakeryApiClient, StorageFolderItem } from "../../api/client.ts";
import { refusedDownload } from "./media-failure.ts";

export type DownloadOutcome = "saved" | "mismatch" | "failed";

export async function downloadStoredFile(
  api: BakeryApiClient,
  organizationId: string,
  file: Pick<StorageFolderItem, "id" | "name" | "mediaType">,
  revision: number | undefined,
  mediaType: string | null | undefined,
): Promise<DownloadOutcome> {
  const result = await api.files.content(organizationId, file.id, revision);
  if (!result.ok) {
    return refusedDownload(result.error) === "mismatch" ? "mismatch" : "failed";
  }
  if (result.data.status !== 200 || result.data.content === null) {
    return "failed";
  }
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(result.data.content)], {
      type: mediaType ?? file.mediaType ?? "application/octet-stream",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  URL.revokeObjectURL(url);
  return "saved";
}

export async function copyFileLink(fileId: string): Promise<boolean> {
  try {
    const address = new URL(window.location.href);
    address.search = "";
    address.searchParams.set("file", fileId);
    await navigator.clipboard.writeText(address.href);
    return true;
  } catch {
    return false;
  }
}

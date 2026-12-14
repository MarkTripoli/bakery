import type { ComponentProps } from "react";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { openInViewer } from "../file-viewer/open-in-viewer.ts";
import { useOpenArtifactInPanel } from "./open-artifact.ts";

export function PanelArtifactLink(
  { taskId, artifactId, versionId, ...link }:
    & Omit<ComponentProps<typeof UI.Link>, "href" | "onClick">
    & {
      readonly taskId: string;
      readonly artifactId: string;
      readonly versionId?: string;
    },
) {
  const openInPanel = useOpenArtifactInPanel();
  const navigate = useNavigate();
  const page = `/tasks/${taskId}/artifacts/${artifactId}`;
  return (
    <UI.Link
      {...link}
      href={versionId === undefined
        ? page
        : `${page}?version=${encodeURIComponent(versionId)}`}
      onClick={(event) =>
        openInViewer(event, () => {
          if (openInPanel !== null) {
            openInPanel(artifactId, versionId);
            return;
          }
          void navigate({
            to: "/tasks/$taskId/artifacts/$artifactId",
            params: { taskId, artifactId },
            search: versionId === undefined ? {} : { version: versionId },
          });
        })}
    />
  );
}

import type { ComponentProps } from "react";
import { useNavigate } from "@tanstack/react-router";
import { InlineLink } from "@/components/ui/inline-link";
import { cn } from "@/lib/utils";
import { openInViewer } from "../file-viewer/open-in-viewer.ts";
import { useOpenArtifactInPanel } from "./open-artifact.ts";
import { useOpenInPanel } from "./panel-item.ts";

export function PanelArtifactLink(
  { taskId, artifactId, versionId, variant, className, ...link }:
    & Omit<ComponentProps<typeof InlineLink>, "href" | "onClick">
    & {
      readonly variant?: "quiet";
      readonly taskId: string;
      readonly artifactId: string;
      readonly versionId?: string;
    },
) {
  const openItem = useOpenInPanel();
  const openInPanel = useOpenArtifactInPanel();
  const navigate = useNavigate();
  const page = `/tasks/${taskId}/artifacts/${artifactId}`;
  return (
    <InlineLink
      {...link}
      className={cn(
        variant === "quiet"
          ? "font-normal text-foreground no-underline hover:underline"
          : null,
        className,
      )}
      href={versionId === undefined
        ? page
        : `${page}?version=${encodeURIComponent(versionId)}`}
      onClick={(event) =>
        openInViewer(event, () => {
          if (openItem !== null) {
            openItem(
              versionId === undefined
                ? { kind: "artifact", id: artifactId }
                : { kind: "artifact", id: artifactId, version: versionId },
            );
            return;
          }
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

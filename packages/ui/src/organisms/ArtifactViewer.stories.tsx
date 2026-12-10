import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ArtifactViewer, Stack } from "@bakery/ui";
import { artifactMarkdown } from "../fixtures/artifact.tsx";
import { markdownLabels } from "../fixtures/markdown.ts";
const meta = {
  title: "Bakery/Organisms/ArtifactViewer",
  parameters: { catalogId: "ui.artifactViewer", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;
export const Contract: StoryObj = {
  render: () => {
    const [src, setSrc] = useState("");
    useEffect(() => {
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a23sAAAAASUVORK5CYII=",
        ),
        (character) => character.charCodeAt(0),
      );
      const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      setSrc(url);
      return () => URL.revokeObjectURL(url);
    }, []);
    return (
      <Stack>
        <ArtifactViewer
          label="Preview · Markdown"
          content={{
            kind: "markdown",
            text: artifactMarkdown,
            labels: markdownLabels,
          }}
        />
        <ArtifactViewer
          label="Preview · Text"
          content={{
            kind: "text",
            text: "<script>globalThis.artifactExecuted = true</script>",
          }}
        />
        <ArtifactViewer
          label="Preview · Patch"
          content={{
            kind: "patch",
            text: "--- a/evidence.ts\n+++ b/evidence.ts\n-volatile\n+durable",
          }}
        />
        <ArtifactViewer
          label="Preview · Diff review"
          content={{
            kind: "diff",
            documentKey: "diff-review",
            labels: {
              files: "Changed files",
              oldLine: "Old line",
              newLine: "New line",
              change: "Change",
              moreLines: "Show more lines",
              moreFiles: "Show more files",
              filesShown: (shown, total) =>
                `Showing ${shown} of ${total} files`,
              added: "Added",
              removed: "Removed",
            },
            files: [
              {
                path: "evidence.ts",
                announcement: "Showing evidence.ts",
                counts: { added: 1, removed: 1 },
                lines: [
                  { kind: "hunk", text: "@@ -1,2 +1,2 @@" },
                  {
                    kind: "context",
                    text: "export {",
                    oldNumber: 1,
                    newNumber: 1,
                  },
                  { kind: "removed", text: "  volatile", oldNumber: 2 },
                  { kind: "added", text: "  durable", newNumber: 2 },
                ],
              },
              {
                path: "logo.png",
                announcement: "Showing logo.png",
                status: "Binary file",
                notice: "There are no lines to show.",
                lines: [],
              },
              {
                path: "data/export.csv",
                announcement: "Showing data/export.csv",
                countsNote: "Too large to count",
                lines: [
                  { kind: "hunk", text: "@@ -1,1 +1,1 @@" },
                  { kind: "removed", text: "id,name", oldNumber: 1 },
                  { kind: "added", text: "id,name\r", newNumber: 1 },
                ],
              },
            ],
          }}
        />
        <ArtifactViewer
          label="Preview · Log"
          content={{
            kind: "log",
            text: "12:00:00 worker started\n12:00:01 revision published",
          }}
        />
        <ArtifactViewer
          label="Preview · Image"
          content={{
            kind: "image",
            src,
            alt: "Verified PNG fixture",
            unavailableLabel: "Image unavailable",
          }}
        />
        <ArtifactViewer
          label="Preview · Image, full size"
          size="full"
          content={{
            kind: "image",
            src,
            alt: "Verified PNG fixture",
            unavailableLabel: "Image unavailable",
          }}
        />
        <ArtifactViewer
          label="Preview · Video"
          content={{
            kind: "video",
            src:
              "/v1/storage/files/00000000-0000-4000-8000-000000000041/content",
            label: "Video: demo.mp4",
            unavailableLabel: "Video unavailable",
          }}
        />
        <ArtifactViewer
          label="Preview · Audio"
          content={{
            kind: "audio",
            src:
              "/v1/storage/files/00000000-0000-4000-8000-000000000042/content",
            label: "Audio: standup.mp3",
            unavailableLabel: "Audio unavailable",
          }}
        />
        <ArtifactViewer
          label="Preview · Player refused"
          content={{
            kind: "video",
            src: "javascript:globalThis.artifactExecuted = true",
            label: "Video: refused",
            unavailableLabel: "Video unavailable",
          }}
        />
        <ArtifactViewer
          label="Download only"
          content={{
            kind: "unsupported",
            message: "This media type cannot be previewed.",
          }}
        />
        <ArtifactViewer
          label="Loading preview"
          content={{
            kind: "text",
            text: "Must not render before verification",
          }}
          state="loading"
        />
        <ArtifactViewer
          label="Digest verification failed"
          content={{
            kind: "text",
            text: "Must not render after verification failure",
          }}
          state="error"
        />
        <ArtifactViewer
          label="Untrusted Markdown"
          content={{
            kind: "markdown",
            labels: markdownLabels,
            text:
              '# Safe heading\n\n<script>globalThis.artifactExecuted = true</script>\n\n<img src=x onerror="globalThis.artifactExecuted=true">\n\n[Unsafe](javascript:alert%281%29)\n\n[Encoded](java&#x73;cript:alert%281%29)\n\n![Remote](https://example.test/tracker.png)\n\n[Safe link](https://example.test/docs)\n\n**Bold text** and `inline code`',
          }}
        />
      </Stack>
    );
  },
};

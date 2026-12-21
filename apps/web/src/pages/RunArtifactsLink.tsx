import { InlineLink } from "@/components/ui/inline-link";
import { useOpenArtifactsInPanel } from "./task-tools/open-artifact.ts";

export function RunArtifactsLink({ label }: { readonly label: string }) {
  const openArtifacts = useOpenArtifactsInPanel();
  if (openArtifacts === null) return null;
  return (
    <InlineLink
      href="#artifacts"
      onClick={(event) => {
        event.preventDefault();
        openArtifacts();
      }}
    >
      {label}
    </InlineLink>
  );
}

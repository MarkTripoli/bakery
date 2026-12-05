import * as UI from "@bakery/ui";

export function RunArtifactsLink({ label }: { readonly label: string }) {
  return (
    <UI.Link
      href="#task-run-artifacts"
      variant="sentence"
      onClick={(event) => {
        event.preventDefault();
        const target = document.getElementById("task-run-artifacts");
        target?.scrollIntoView({ block: "start" });
        target?.focus();
      }}
    >
      {label}
    </UI.Link>
  );
}

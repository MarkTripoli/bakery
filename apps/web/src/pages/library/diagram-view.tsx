import { useNavigate, useSearch } from "@tanstack/react-router";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export type DiagramView = "diagram" | "outline";

export function useDiagramView(): readonly [
  DiagramView,
  (next: DiagramView) => void,
] {
  const search = useSearch({ strict: false }) as { view?: string };
  const navigate = useNavigate();
  const view: DiagramView = search.view === "outline" ? "outline" : "diagram";
  return [view, (next) => {
    void navigate({
      replace: true,
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        view: next === "outline" ? "outline" : undefined,
      }),
    } as never);
  }];
}

export function DiagramViewSwitch(
  { onChange, view }: Readonly<
    { onChange: (next: DiagramView) => void; view: DiagramView }
  >,
) {
  const { translate } = useI18n();
  if (useShellViewport() === "phone") return null;
  return (
    <ToggleGroup
      aria-label={translate("library.editor.view.label" as never)}
      data-name="workflow-view"
      onValueChange={(next) => {
        if (next === "") return;
        onChange(next === "outline" ? "outline" : "diagram");
      }}
      type="single"
      value={view}
      variant="outline"
    >
      <ToggleGroupItem className="pointer-coarse:h-11" value="diagram">
        {translate("library.editor.view.diagram" as never)}
      </ToggleGroupItem>
      <ToggleGroupItem className="pointer-coarse:h-11" value="outline">
        {translate("library.editor.view.outline" as never)}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

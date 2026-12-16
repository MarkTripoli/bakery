import { useNavigate, useSearch } from "@tanstack/react-router";
import { SegmentedControl } from "@bakery/ui";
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
    <SegmentedControl
      aria-label={translate("library.editor.view.label" as never)}
      name="workflow-view"
      onChange={(next) => onChange(next === "outline" ? "outline" : "diagram")}
      options={[
        {
          label: translate("library.editor.view.diagram" as never),
          value: "diagram",
        },
        {
          label: translate("library.editor.view.outline" as never),
          value: "outline",
        },
      ]}
      value={view}
      variant="inline"
    />
  );
}

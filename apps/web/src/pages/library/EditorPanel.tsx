import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { ShellViewport } from "../../app/responsive.ts";

export type EditorPanelHost = {
  readonly viewport: ShellViewport;
  readonly size: UI.PaneSize | undefined;
  readonly onSizeChange: (size: UI.PaneSize) => void;
  readonly sheetOpen: boolean;
  readonly onDismiss: () => void;
  readonly needsYou: string | undefined;
  readonly focusTitle: () => boolean;
  readonly toast: ReactNode;
};

export const EditorPanelContext = createContext<EditorPanelHost | null>(null);

export function EditorPanel(
  { children, footer, id, label, lead, testId, title }: {
    readonly children: ReactNode;
    readonly footer?: ReactNode;
    readonly id: string;
    readonly label: string;
    readonly lead?: ReactNode;
    readonly testId?: string;
    readonly title: string;
  },
) {
  const host = useContext(EditorPanelContext);
  const { translate } = useI18n();
  const wide = host?.viewport === "desktop";

  const latest = useRef(host);
  latest.current = host;

  useEffect(() => {
    if (!wide || !latest.current?.focusTitle()) return;
    document.querySelector<HTMLElement>("[data-panel-title]")?.focus();
  }, [title, wide]);

  if (host === null) {
    throw new Error("EditorPanel is rendered outside the editor");
  }

  const body = (
    <UI.Stack gap="standard">
      {lead}
      {children}
      {footer}
    </UI.Stack>
  );

  if (wide) {
    return (
      <UI.SidePanel
        id={id}
        data-testid={testId ?? id}
        heading={
          <UI.Heading
            data-panel-title
            level="subsection-compact"
            rank={2}
            tabIndex={-1}
          >
            {title}
          </UI.Heading>
        }
        labels={{
          panel: label,
          resize: translate("library.editor.panel.resize" as never),
          minimize: translate("library.editor.panel.hide" as never),
          show: translate("library.editor.panel.show" as never),
        }}
        {...(host.needsYou === undefined ? {} : { needsYou: host.needsYou })}
        onSizeChange={host.onSizeChange}
        pane="panels"
        {...(host.size === undefined ? {} : { size: host.size })}
      >
        {body}
      </UI.SidePanel>
    );
  }

  return (
    <UI.Sheet
      aria-label={label}
      data-testid={testId ?? id}
      id={id}
      onOpenChange={(open) => {
        if (!open) host.onDismiss();
      }}
      open={host.sheetOpen}
      title={title}
      variant={host.viewport === "tablet" ? "side" : "bottom"}
    >
      {body}
      {host.sheetOpen ? host.toast : null}
    </UI.Sheet>
  );
}

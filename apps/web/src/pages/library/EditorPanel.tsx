import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { type PaneSize, SidePanel } from "@/components/ui/side-panel";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { ShellViewport } from "../../app/responsive.ts";

export type EditorPanelHost = {
  readonly viewport: ShellViewport;
  readonly size: PaneSize | undefined;
  readonly onSizeChange: (size: PaneSize) => void;
  readonly sheetOpen: boolean;
  readonly onDismiss: () => void;
  readonly needsYou: string | undefined;
  readonly focusTitle: () => boolean;
  readonly covered: boolean;
  readonly toast: ReactNode;
};

export function panelTitleElement(panelId: string): HTMLElement | null {
  return document.getElementById(panelId)?.querySelector<HTMLElement>(
    "[data-panel-title]",
  ) ?? null;
}

type PanelBody = {
  readonly element: HTMLDivElement;
  lastFocused: HTMLElement | null;
};

function panelBody(): PanelBody {
  const element = document.createElement("div");
  element.className = "flex flex-col gap-4";
  element.dataset.uiRegion = "editor-panel-body";
  const body: PanelBody = { element, lastFocused: null };
  element.addEventListener("focusin", (event) => {
    body.lastFocused = event.target instanceof HTMLElement
      ? event.target
      : null;
  });
  return body;
}

function openerOf(
  panelId: string,
  remembered: HTMLElement | null,
): HTMLElement | null {
  if (remembered?.isConnected) return remembered;
  return document.querySelector<HTMLElement>(
    `[aria-haspopup="dialog"][aria-controls="${CSS.escape(panelId)}"]`,
  );
}

const PanelPlacementContext = createContext(0);

export function useEditorPanelPlacement(): number {
  return useContext(PanelPlacementContext);
}

function focusWasDropped(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

function moveBody(body: PanelBody, host: HTMLElement): boolean {
  if (body.element.parentNode === host) return false;
  host.appendChild(body.element);
  const kept = body.lastFocused;
  if (kept !== null && body.element.contains(kept) && focusWasDropped()) {
    kept.focus({ preventScroll: true });
  }
  return true;
}

export const EditorPanelContext = createContext<EditorPanelHost | null>(null);

export function EditorPanel(
  { children, footer, hideable = true, id, label, lead, testId, title }: {
    readonly children: ReactNode;
    readonly footer?: ReactNode;
    readonly hideable?: boolean;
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
  const returnFocus = useRef<HTMLElement | null>(null);
  const sheetShown = !wide && host?.sheetOpen === true;
  const sheetModal = useRef({ shown: false, modal: true });
  if (sheetModal.current.shown !== sheetShown) {
    sheetModal.current = { shown: sheetShown, modal: !host?.covered };
  }
  const [panel] = useState(panelBody);
  const mount = panel.element;
  const [placement, setPlacement] = useState(0);
  const place = useCallback((node: HTMLDivElement | null) => {
    if (node !== null && moveBody(panel, node)) {
      setPlacement((count) => count + 1);
    }
  }, [panel]);

  useEffect(() => {
    if (!wide || !latest.current?.focusTitle()) return;
    const panel = document.getElementById(id);
    if (panel?.contains(document.activeElement)) return;
    panelTitleElement(id)?.focus();
  }, [id, title, wide]);

  if (host === null) {
    throw new Error("EditorPanel is rendered outside the editor");
  }

  const body = createPortal(
    <PanelPlacementContext.Provider value={placement}>
      {lead}
      {children}
      {footer}
    </PanelPlacementContext.Provider>,
    mount,
  );
  const slot = <div className="contents" ref={place} />;

  if (wide) {
    return (
      <>
        <SidePanel
          id={id}
          data-hideable={hideable}
          data-testid={testId ?? id}
          heading={
            <h2
              className="m-0 text-base font-medium outline-none"
              data-panel-title
              tabIndex={-1}
            >
              {title}
            </h2>
          }
          labels={{
            panel: label,
            resize: translate("library.editor.panel.resize"),
            minimize: translate("library.editor.panel.hide"),
            show: translate("library.editor.panel.show"),
          }}
          {...(host.needsYou === undefined ? {} : { needsYou: host.needsYou })}
          onSizeChange={host.onSizeChange}
          pane="panels"
          {...(host.size === undefined ? {} : {
            size: hideable ? host.size : { ...host.size, minimized: false },
          })}
        >
          {slot}
        </SidePanel>
        {body}
      </>
    );
  }

  return (
    <>
      <Sheet
        onOpenChange={(open) => {
          if (!open) host.onDismiss();
        }}
        modal={sheetModal.current.modal}
        open={host.sheetOpen}
      >
        <SheetContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            openerOf(id, returnFocus.current)?.focus();
          }}
          onOpenAutoFocus={() => {
            const active = document.activeElement;
            if (active instanceof HTMLElement && mount.contains(active)) return;
            returnFocus.current = active instanceof HTMLElement ? active : null;
          }}
          onInteractOutside={(event) => {
            if (
              !sheetModal.current.modal || mount.contains(event.target as Node)
            ) {
              event.preventDefault();
            }
          }}
          onEscapeKeyDown={(event) => {
            const target = event.target as Element | null;
            if (target?.closest?.("[data-escape-owner]")) {
              event.preventDefault();
            }
          }}
          aria-describedby={undefined}
          aria-label={label}
          className={host.viewport === "tablet"
            ? "w-(--layout-menu)! max-w-full! gap-0 sm:max-w-none!"
            : "h-[85dvh]! gap-0 data-[side=bottom]:data-open:slide-in-from-bottom-0"}
          data-testid={testId ?? id}
          id={id}
          showCloseButton={false}
          side={host.viewport === "tablet" ? "right" : "bottom"}
        >
          <SheetHeader className="flex-row items-center justify-between gap-4">
            <SheetTitle>{title}</SheetTitle>
            <SheetClose asChild>
              <Button
                aria-label={translate("library.editor.panel.close")}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <XIcon aria-hidden="true" />
              </Button>
            </SheetClose>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{slot}</div>
          {host.sheetOpen ? host.toast : null}
        </SheetContent>
      </Sheet>
      {body}
    </>
  );
}

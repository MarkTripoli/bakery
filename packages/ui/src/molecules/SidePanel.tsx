import type { HTMLAttributes, ReactNode } from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { IconButton } from "../atoms/IconButton.tsx";
import {
  PaneHandle,
  paneInlineSize,
  useBesideContent,
} from "../foundations/pane-handle.tsx";
import {
  initialPaneSize,
  type PaneName,
  type PaneSize,
} from "../foundations/pane-size.ts";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../glass.css";

export type SidePanelProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLElement>, "onChange">>
  & {
    children: ReactNode;
    heading?: ReactNode;
    pane: PaneName;
    side: "start" | "end";
    size?: PaneSize;
    onSizeChange: (size: PaneSize) => void;
    needsYou?: string;
    labels: {
      panel: string;
      resize: string;
      minimize: string;
      show: string;
    };
  };

export function SidePanel(
  {
    children,
    heading,
    labels,
    needsYou,
    onSizeChange,
    pane,
    side,
    size = initialPaneSize(pane),
    ...props
  }: SidePanelProps,
) {
  const beside = useBesideContent(pane);
  const { width } = size;
  const minimized = beside && size.minimized;
  const action = minimized ? labels.show : labels.minimize;
  const marked = minimized && needsYou !== undefined;
  const chevron = (side === "start") === minimized
    ? "chevron-right"
    : "chevron-left";

  const toggle = beside && (
    <span className="ui-side-panel__toggle">
      <IconButton
        aria-expanded={!minimized}
        data-pane-toggle=""
        label={marked ? `${action}. ${needsYou}` : action}
        onClick={() => onSizeChange({ width, minimized: !minimized })}
        title={action}
        variant="compact"
      >
        <IconGlyph name={chevron} />
      </IconButton>
      {marked ? <span className="ui-side-panel__mark" /> : null}
    </span>
  );

  return (
    <aside
      {...props}
      aria-label={labels.panel}
      className="ui-side-panel"
      data-state={!beside ? "stacked" : minimized ? "minimized" : "open"}
      data-ui-component="sidePanel"
      data-variant={side}
      style={beside && !minimized
        ? { inlineSize: paneInlineSize(size) }
        : undefined}
    >
      <div className="ui-side-panel__bar">
        {side === "start" ? toggle : null}
        {minimized || !heading
          ? null
          : <div className="ui-side-panel__heading">{heading}</div>}
        {side === "end" ? toggle : null}
      </div>
      <div className="ui-side-panel__body" hidden={minimized}>{children}</div>
      {beside && !minimized
        ? (
          <PaneHandle
            label={labels.resize}
            onSizeChange={onSizeChange}
            pane={pane}
            side={side}
            size={size}
          />
        )
        : null}
    </aside>
  );
}

import { type IframeHTMLAttributes, useEffect, useRef, useState } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../atoms/atoms.css";

export type PreviewFrameProps =
  & SemanticNativeProps<
    Omit<
      IframeHTMLAttributes<HTMLIFrameElement>,
      | "allow"
      | "allowFullScreen"
      | "children"
      | "name"
      | "referrerPolicy"
      | "sandbox"
      | "srcDoc"
      | "title"
    >
  >
  & {
    /** The frame's name: the target a hand-off form posts into to open the preview here. */
    name: string;
    /** The frame's accessible name, such as "Preview of Add a notes line to the README". */
    title: string;
    /** The width in CSS pixels the page lays out at, shrunk to fit; null fills the space. */
    deviceWidth?: number | null;
  };

/**
 * The frame a task's running app is shown in. The app is served from its own
 * origin, separate from Bakery's, so it may run scripts, keep its own storage
 * and cookies, submit forms and open windows; it never shares Bakery's sign-in.
 * It can start empty: the caller posts a one-use grant into it by name. A device
 * width lays the page out at that width and shrinks the result to fit.
 */
export function PreviewFrame(
  { name, title, deviceWidth = null, ...props }: PreviewFrameProps,
) {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ inline: number; block: number } | null>(
    null,
  );
  useEffect(() => {
    const node = stage.current;
    if (!node || deviceWidth === null) return;
    const read = () =>
      setSize({ inline: node.clientWidth, block: node.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [deviceWidth]);
  const scale = deviceWidth === null || size === null || size.inline === 0
    ? 1
    : Math.min(1, size.inline / deviceWidth);
  const scaled = deviceWidth !== null && size !== null;
  return (
    <div
      className="ui-preview-frame"
      data-state="default"
      data-ui-component="previewFrame"
      data-variant={deviceWidth === null ? "fit" : "device"}
      ref={stage}
    >
      <iframe
        {...props}
        className="ui-preview-frame__page"
        name={name}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
        style={scaled
          ? {
            blockSize: size.block / scale,
            inlineSize: deviceWidth,
            transform: `scale(${scale})`,
          }
          : undefined}
        title={title}
      />
    </div>
  );
}

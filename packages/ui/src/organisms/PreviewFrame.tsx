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
    name: string;
    title: string;
    deviceWidth?: number | null;
  };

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
      data-variant="default"
      data-device={deviceWidth === null ? undefined : ""}
    >
      <div className="ui-preview-frame__stage" ref={stage}>
        <iframe
          {...props}
          className="ui-preview-frame__page"
          name={name}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
          style={scaled
            ? {
              blockSize: size.block / scale,
              inlineSize: deviceWidth,
              insetInlineStart: "50%",
              marginInlineStart: -deviceWidth / 2,
              transform: `scale(${scale})`,
            }
            : undefined}
          title={title}
        />
      </div>
    </div>
  );
}

import {
  type HTMLAttributes,
  type MouseEvent,
  type ReactEventHandler,
  useEffect,
  useRef,
  useState,
} from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Skeleton } from "../atoms/Skeleton.tsx";
import {
  type DeviceScreenPoint,
  devicePointOf,
} from "./device-screen-point.ts";
import "./device-screen.css";

const TAP_RING_MILLISECONDS = 300;

export type DeviceScreenProps =
  & SemanticNativeProps<
    Omit<HTMLAttributes<HTMLDivElement>, "children" | "onError" | "onLoad">
  >
  & {
    alt: string;
    fit?: "natural" | "container";
    loading?: boolean;
    onError?: ReactEventHandler<HTMLImageElement>;
    onLoad?: ReactEventHandler<HTMLImageElement>;
    onTap?: (point: DeviceScreenPoint) => void;
    src: string | null;
    state?: "default" | "dimmed";
  };

type Ring = {
  readonly id: number;
  readonly left: string;
  readonly top: string;
};

export function DeviceScreen(
  {
    alt,
    fit = "natural",
    loading = false,
    onError,
    onLoad,
    onTap,
    src,
    state = "default",
    ...props
  }: DeviceScreenProps,
) {
  const root = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [ring, setRing] = useState<Ring | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (ring === null) return;
    const timer = setTimeout(() => setRing(null), TAP_RING_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [ring]);
  const placeholder = src === null || loading || shown === null;
  const tap = (event: MouseEvent<HTMLDivElement>) => {
    root.current?.focus();
    if (onTap === undefined || placeholder) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = devicePointOf(
      bounds,
      {
        width: image.current?.naturalWidth ?? 0,
        height: image.current?.naturalHeight ?? 0,
      },
      { x: event.clientX, y: event.clientY },
    );
    if (point === null) return;
    setRing({
      id: (ring?.id ?? 0) + 1,
      left: `${(event.clientX - bounds.left) / bounds.width * 100}%`,
      top: `${(event.clientY - bounds.top) / bounds.height * 100}%`,
    });
    onTap(point);
  };
  return (
    <div
      className="ui-device-screen"
      ref={root}
      {...props}
      data-fit={fit}
      data-interactive={onTap === undefined ? undefined : "true"}
      data-state={placeholder ? "loading" : state}
      data-ui-component="deviceScreen"
      data-variant="default"
    >
      <div className="ui-device-screen__bezel">
        <div className="ui-device-screen__glass" onClick={tap}>
          {shown === null ? null : (
            <img
              alt={alt}
              className="ui-device-screen__image"
              ref={image}
              src={shown}
            />
          )}
          {src === null ? null : (
            <img
              alt=""
              className="ui-device-screen__incoming"
              key={src}
              onError={onError}
              onLoad={(event) => {
                setShown(src);
                onLoad?.(event);
              }}
              src={src}
            />
          )}
          {placeholder
            ? (
              <div className="ui-device-screen__placeholder">
                <Skeleton shape="surface" />
              </div>
            )
            : null}
          {ring === null ? null : (
            <span
              className="ui-device-screen__tap"
              data-ui-component="deviceScreenTap"
              key={ring.id}
              style={{ left: ring.left, top: ring.top }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

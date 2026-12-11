import type { HTMLAttributes, ReactEventHandler } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Skeleton } from "../atoms/Skeleton.tsx";
import "./device-screen.css";

export type DeviceScreenProps =
  & SemanticNativeProps<
    Omit<HTMLAttributes<HTMLDivElement>, "children" | "onError" | "onLoad">
  >
  & {
    alt: string;
    fit?: "natural" | "container";
    onError?: ReactEventHandler<HTMLImageElement>;
    onLoad?: ReactEventHandler<HTMLImageElement>;
    src: string | null;
    state?: "default" | "dimmed";
  };

export function DeviceScreen(
  { alt, fit = "natural", onError, onLoad, src, state = "default", ...props }:
    DeviceScreenProps,
) {
  return (
    <div
      className="ui-device-screen"
      {...props}
      data-fit={fit}
      data-state={src === null ? "loading" : state}
      data-ui-component="deviceScreen"
      data-variant="default"
    >
      <div className="ui-device-screen__bezel">
        <div className="ui-device-screen__glass">
          {src === null ? <Skeleton shape="surface" /> : (
            <img
              alt={alt}
              className="ui-device-screen__image"
              onError={onError}
              onLoad={onLoad}
              src={src}
            />
          )}
        </div>
      </div>
    </div>
  );
}

import type { HTMLAttributes } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { scene } from "../brand/scene-assets.ts";
import { useTheme } from "../atoms/ThemeProvider.tsx";
import "../feedback.css";
import "./loading-screen.css";

export type LoadingScreenProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    message: string;
  };

/** The whole-app wait: the loading scene with one line under it. */
export function LoadingScreen({ message, ...props }: LoadingScreenProps) {
  const { resolvedTheme } = useTheme();
  const art = scene("loading", { theme: resolvedTheme });
  return (
    <div
      aria-busy="true"
      className="ui-loading-screen"
      role="status"
      {...props}
      data-ui-component="loadingScreen"
      data-state="loading"
    >
      <img
        alt=""
        className="ui-loading-screen__scene"
        height={art.height}
        src={art.src}
        srcSet={art.srcSet}
        width={art.width}
      />
      <p className="ui-loading-screen__message">{message}</p>
    </div>
  );
}

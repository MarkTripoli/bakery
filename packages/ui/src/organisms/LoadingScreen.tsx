import type { HTMLAttributes } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Scene } from "../atoms/Scene.tsx";
import "../feedback.css";
import "./loading-screen.css";

export type LoadingScreenProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    message: string;
  };

export function LoadingScreen({ message, ...props }: LoadingScreenProps) {
  return (
    <div
      aria-busy="true"
      className="ui-loading-screen"
      role="status"
      {...props}
      data-ui-component="loadingScreen"
      data-state="loading"
      data-variant="default"
    >
      <Scene scene="loading" size="page" />
      <p className="ui-loading-screen__message">{message}</p>
    </div>
  );
}

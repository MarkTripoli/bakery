import { type HTMLAttributes, useRef } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Scene } from "../atoms/Scene.tsx";
import { useDocumentTheme } from "../atoms/use-document-theme.ts";
import "../feedback.css";
import "./loading-screen.css";

export type LoadingScreenProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    message: string;
  };

export function LoadingScreen({ message, ...props }: LoadingScreenProps) {
  const root = useRef<HTMLDivElement>(null);
  const theme = useDocumentTheme(root);
  return (
    <div
      ref={root}
      aria-busy="true"
      className="ui-loading-screen"
      role="status"
      {...props}
      data-ui-component="loadingScreen"
      data-state="loading"
      data-variant="default"
    >
      <Scene scene="loading" size="page" theme={theme} />
      <p className="ui-loading-screen__message">{message}</p>
    </div>
  );
}

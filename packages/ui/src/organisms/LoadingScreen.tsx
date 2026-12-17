import { type HTMLAttributes, type Ref, useRef } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Scene } from "../atoms/Scene.tsx";
import { useDocumentTheme } from "../atoms/use-document-theme.ts";
import { useMergedRefs } from "../atoms/use-merged-refs.ts";
import "../feedback.css";
import "./loading-screen.css";

export type LoadingScreenProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    message: string;
    ref?: Ref<HTMLDivElement>;
  };

export function LoadingScreen({ message, ref, ...props }: LoadingScreenProps) {
  const root = useRef<HTMLDivElement>(null);
  const theme = useDocumentTheme(root);
  const mergedRef = useMergedRefs(root, ref);
  return (
    <div
      ref={mergedRef}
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

import {
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  useEffect,
  useRef,
} from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Scene } from "../atoms/Scene.tsx";
import { useDocumentTheme } from "../atoms/use-document-theme.ts";
import { useMergedRefs } from "../atoms/use-merged-refs.ts";
import "./status-page.css";

export type StatusPageScene =
  | "not-found"
  | "server-error"
  | "forbidden"
  | "offline"
  | "reconnecting"
  | "maintenance";

export type StatusPageProps =
  & Omit<SemanticNativeProps<HTMLAttributes<HTMLElement>>, "title">
  & {
    scene: StatusPageScene;
    title: string;
    description: string;
    detail?: ReactNode;
    action?: ReactNode;
    ref?: Ref<HTMLElement>;
  };

export function StatusPage(
  { scene: sceneId, title, description, detail, action, ref, ...props }:
    StatusPageProps,
) {
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  const theme = useDocumentTheme(root);
  const mergedRef = useMergedRefs(root, ref);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      {...props}
      ref={mergedRef}
      className="ui-status-page"
      data-ui-component="statusPage"
      data-scene={sceneId}
      data-state="default"
      data-variant={sceneId}
    >
      <Scene scene={sceneId} size="page" theme={theme} />
      <h1 className="ui-status-page__title" ref={heading} tabIndex={-1}>
        {title}
      </h1>
      <p className="ui-status-page__description">{description}</p>
      {detail ? <div className="ui-status-page__detail">{detail}</div> : null}
      {action ? <div className="ui-status-page__action">{action}</div> : null}
    </section>
  );
}

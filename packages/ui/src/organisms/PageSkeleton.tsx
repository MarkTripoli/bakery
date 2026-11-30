import type { HTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Skeleton } from "../atoms/Skeleton.tsx";
import "./page-skeleton.css";

export type PageSkeletonVariant = "table" | "detail" | "settings" | "task";

export type PageSkeletonProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    variant: PageSkeletonVariant;
    label: string;
    heading?: ReactNode;
  };

const TABLE_ROWS = 8;
const FACT_ROWS = 5;
const SETTING_ROWS = 4;
const CONVERSATION_LINES = 6;

const rows = (count: number) =>
  Array.from({ length: count }, (_, index) => index);

function TableBody() {
  return (
    <>
      <div className="ui-page-skeleton__filters">
        <Skeleton shape="control" />
        <Skeleton shape="control" />
      </div>
      {rows(TABLE_ROWS).map((index) => <Skeleton key={index} shape="row" />)}
    </>
  );
}

function DetailBody() {
  return (
    <>
      {rows(FACT_ROWS).map((index) => (
        <div className="ui-page-skeleton__fact" key={index}>
          <Skeleton shape="text" />
          <Skeleton shape="text" />
        </div>
      ))}
      <Skeleton shape="surface" />
    </>
  );
}

function SettingsBody() {
  return (
    <>
      <Skeleton shape="text" />
      {rows(SETTING_ROWS).map((index) => (
        <div className="ui-page-skeleton__setting" key={index}>
          <Skeleton shape="text" />
          <Skeleton shape="control" />
        </div>
      ))}
    </>
  );
}

function TaskBody() {
  return (
    <div className="ui-page-skeleton__task">
      <div className="ui-page-skeleton__conversation">
        {rows(CONVERSATION_LINES).map((index) => (
          <Skeleton key={index} shape="text" />
        ))}
      </div>
      <Skeleton shape="surface" />
    </div>
  );
}

const BODIES: Record<PageSkeletonVariant, () => React.JSX.Element> = {
  table: TableBody,
  detail: DetailBody,
  settings: SettingsBody,
  task: TaskBody,
};

/** The shape of a page while its data loads, so nothing shifts when it arrives. */
export function PageSkeleton(
  { variant, label, heading, ...props }: PageSkeletonProps,
) {
  const Body = BODIES[variant];
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className="ui-page-skeleton"
      role="status"
      {...props}
      data-ui-component="pageSkeleton"
      data-state="loading"
      data-variant={variant}
    >
      {heading === undefined
        ? (
          <div className="ui-page-skeleton__title">
            <Skeleton shape="control" />
          </div>
        )
        : heading}
      <Body />
    </div>
  );
}

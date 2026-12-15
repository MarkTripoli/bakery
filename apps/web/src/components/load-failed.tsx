import type { HTMLAttributes, ReactNode } from "react";
import { Scene, type SceneId } from "@bakery/ui";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { cn } from "@/lib/utils";

export type LoadFailedStateProps =
  & Omit<
    HTMLAttributes<HTMLDivElement>,
    "title" | "className" | "style" | "children" | "role"
  >
  & Readonly<{
    title: ReactNode;
    description?: ReactNode;
    action?: ReactNode;
    scene?: SceneId;
    headingLevel?: 1 | 2;
    state?: "default" | "retrying";
    variant?: "region" | "page";
    size?: "page" | "panel";
  }>;

const FRAME = {
  page: "gap-4 p-8 md:p-8",
  panel: "gap-3 p-6 md:p-6",
} as const;

const TITLE = {
  page: "m-0 text-lg font-medium tracking-tight text-foreground",
  panel: "m-0 text-sm font-medium text-foreground",
} as const;

export function LoadFailedState(
  {
    title,
    description,
    action,
    scene,
    headingLevel,
    state = "default",
    variant = "region",
    size = "page",
    ...rest
  }: LoadFailedStateProps,
) {
  const Title = (headingLevel ?? (variant === "page" ? 1 : 2)) === 1
    ? "h1"
    : "h2";
  return (
    <Empty
      role="alert"
      aria-busy={state === "retrying" || undefined}
      {...rest}
      data-slot="load-failed"
      data-state={state}
      data-variant={variant}
      className={cn(
        "font-sans text-foreground",
        FRAME[size],
        variant === "page" && "min-h-60",
      )}
    >
      <EmptyHeader>
        {scene
          ? (
            <EmptyMedia>
              <Scene scene={scene} />
            </EmptyMedia>
          )
          : null}
        <Title className={TITLE[size]}>{title}</Title>
        {description
          ? <EmptyDescription>{description}</EmptyDescription>
          : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

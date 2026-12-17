import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import { Scene, type SceneId } from "@bakery/ui";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { useTheme } from "../app/theme-provider.tsx";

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
  const { resolvedTheme } = useTheme();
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
        "bg-card font-sans text-card-foreground",
        FRAME[size],
        variant === "page" && "min-h-60",
      )}
    >
      <EmptyHeader>
        {scene
          ? (
            <EmptyMedia>
              <Scene scene={scene} theme={resolvedTheme} />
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

export function LoadFailedAction(
  { busy = false, children, ...rest }:
    & Omit<ComponentProps<typeof Button>, "variant" | "size" | "className">
    & Readonly<{ busy?: boolean }>,
) {
  return (
    <Button
      aria-busy={busy || undefined}
      {...rest}
      variant="outline"
      size="sm"
      className="pointer-coarse:h-11"
    >
      {busy
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {children}
    </Button>
  );
}

import type { ReactNode } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Scene, type SceneId } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useTheme } from "../app/theme-provider.tsx";

export type StateAction = Readonly<{
  label: string;
  onClick: () => void;
  busy?: boolean;
}>;

type StateProps = Readonly<{
  title: string;
  description?: ReactNode;
  action?: StateAction;
  icon?: ReactNode;
  scene?: SceneId;
  size?: "page" | "panel";
  "data-testid"?: string;
  "data-ui-region"?: string;
}>;

const FRAME = {
  page: "gap-4 p-8 md:p-8",
  panel: "gap-3 p-6 md:p-6",
} as const;

const TITLE = {
  page: "text-lg font-medium tracking-tight text-foreground",
  panel: "text-sm font-medium text-foreground",
} as const;

function StateBody(
  { title, description, action, icon, scene, size = "page" }: StateProps,
) {
  const { resolvedTheme } = useTheme();
  return (
    <>
      <EmptyHeader className="max-w-md">
        {scene
          ? (
            <EmptyMedia>
              <Scene scene={scene} theme={resolvedTheme} />
            </EmptyMedia>
          )
          : icon
          ? <EmptyMedia variant="icon">{icon}</EmptyMedia>
          : null}
        <h2 className={TITLE[size]}>{title}</h2>
        {description
          ? (
            <EmptyDescription className="text-pretty">
              {description}
            </EmptyDescription>
          )
          : null}
      </EmptyHeader>
      {action
        ? (
          <EmptyContent>
            <Button
              variant="outline"
              size="sm"
              className="pointer-coarse:h-11"
              aria-busy={action.busy || undefined}
              disabled={action.busy}
              onClick={action.onClick}
            >
              {action.busy
                ? (
                  <LoaderCircleIcon
                    aria-hidden="true"
                    className="animate-spin"
                  />
                )
                : null}
              {action.label}
            </Button>
          </EmptyContent>
        )
        : null}
    </>
  );
}

function frame(size: StateProps["size"] = "page") {
  return cn("font-sans text-foreground", FRAME[size]);
}

export function NoAccessState(props: StateProps) {
  return (
    <Empty
      data-state="no-access"
      data-testid={props["data-testid"]}
      data-ui-region={props["data-ui-region"]}
      className={frame(props.size)}
    >
      <StateBody scene="forbidden" {...props} />
    </Empty>
  );
}

export function LoadFailedState(props: StateProps) {
  return (
    <Empty
      role="alert"
      data-testid={props["data-testid"]}
      data-ui-region={props["data-ui-region"]}
      data-slot="load-failed"
      data-state="load-failed"
      className={frame(props.size)}
    >
      <StateBody {...props} />
    </Empty>
  );
}

export function NothingHereState(props: StateProps) {
  return (
    <Empty
      data-state="empty"
      data-testid={props["data-testid"]}
      data-ui-region={props["data-ui-region"]}
      className={frame(props.size)}
    >
      <StateBody {...props} />
    </Empty>
  );
}

export function LoadingRows(
  { label, rows = 3, ...rest }: Readonly<{
    label: string;
    rows?: number;
    "data-ui-region"?: string;
  }>,
) {
  return (
    <div
      data-slot="loading-rows"
      role="status"
      aria-busy="true"
      aria-label={label}
      className="flex flex-col gap-2"
      {...rest}
    >
      {Array.from(
        { length: rows },
        (_, row) => <Skeleton key={row} className="h-9 w-full" />,
      )}
    </div>
  );
}

export function NoAccessLine(
  { children, ...rest }: Readonly<{
    children: ReactNode;
    "data-testid"?: string;
  }>,
) {
  return (
    <p
      data-slot="no-access-line"
      className="font-sans text-sm text-muted-foreground"
      {...rest}
    >
      {children}
    </p>
  );
}

export function MutedLine(
  { children, ...data }: Readonly<{
    children: ReactNode;
    "data-seat-memory-line"?: boolean;
  }>,
) {
  return (
    <p
      data-slot="muted-line"
      className="font-sans text-sm text-muted-foreground"
      {...data}
    >
      {children}
    </p>
  );
}

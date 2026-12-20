import type { ReactNode } from "react";
import { CircleAlertIcon, InboxIcon, LockIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";

function StateFrame(
  { icon, title, body, kind, role, children }: {
    readonly icon: ReactNode;
    readonly title: string;
    readonly body: string;
    readonly kind: "empty" | "error" | "no-access";
    readonly role?: "alert";
    readonly children?: ReactNode;
  },
) {
  return (
    <Panel className="flex min-h-76 flex-col items-center justify-center px-8 py-12 text-center">
      <div
        className="flex flex-col items-center"
        data-slot="list-state"
        data-state-kind={kind}
        role={role}
      >
        <span
          aria-hidden
          className="grid size-12 place-items-center rounded-full border bg-raised text-subtle [&_svg]:size-5"
        >
          {icon}
        </span>
        <h2 className="mt-5 text-base font-medium">{title}</h2>
        <p className="mt-1.5 max-w-88 text-sm text-subtle">{body}</p>
        {children
          ? (
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              {children}
            </div>
          )
          : null}
      </div>
    </Panel>
  );
}

export function EmptyState(
  { title, body, action, icon }: {
    readonly title: string;
    readonly body: string;
    readonly action?: ReactNode;
    readonly icon?: ReactNode;
  },
) {
  return (
    <StateFrame
      body={body}
      icon={icon ?? <InboxIcon />}
      kind="empty"
      title={title}
    >
      {action}
    </StateFrame>
  );
}

export function ErrorState(
  { title, body, retryLabel, onRetry }: {
    readonly title: string;
    readonly body: string;
    readonly retryLabel: string;
    readonly onRetry: () => void;
  },
) {
  return (
    <StateFrame
      body={body}
      icon={<CircleAlertIcon className="text-danger" />}
      kind="error"
      role="alert"
      title={title}
    >
      <Button onClick={onRetry} variant="outline">{retryLabel}</Button>
    </StateFrame>
  );
}

export function NoAccessState(
  { title, body }: { readonly title: string; readonly body: string },
) {
  return (
    <StateFrame
      body={body}
      icon={<LockIcon />}
      kind="no-access"
      title={title}
    />
  );
}

const ROW_WIDTHS = ["w-40", "w-52", "w-36", "w-48", "w-44"] as const;

export function LoadingRows(
  { label, rows = 5 }: { readonly label: string; readonly rows?: number },
) {
  return (
    <Panel className="px-5 py-2">
      <div
        aria-busy="true"
        aria-label={label}
        data-slot="loading-rows"
        role="status"
      >
        {Array.from({ length: rows }, (_, index) => (
          <div
            className="flex h-14 items-center gap-4 border-b border-line last:border-b-0"
            key={index}
          >
            <Skeleton className="size-8 rounded-full" />
            <Skeleton
              className={`h-3.5 rounded ${
                ROW_WIDTHS[index % ROW_WIDTHS.length]
              }`}
            />
            <Skeleton className="ml-auto h-3.5 w-24 rounded max-md:hidden" />
            <Skeleton className="h-3.5 w-16 rounded" />
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function PageNoAccess(
  { title, body }: { readonly title: string; readonly body: string },
) {
  return (
    <div data-state="no-access" data-testid="no-access">
      <NoAccessState body={body} title={title} />
    </div>
  );
}

export function FailedState(
  { title, body, retryLabel, onRetry, kind = "server-error" }: {
    readonly title: string;
    readonly body: string;
    readonly retryLabel: string;
    readonly onRetry: () => void;
    readonly kind?: "server-error" | "offline";
  },
) {
  return (
    <div data-failure={kind} data-slot="load-failed" data-state="load-failed">
      <ErrorState
        body={body}
        onRetry={onRetry}
        retryLabel={retryLabel}
        title={title}
      />
    </div>
  );
}

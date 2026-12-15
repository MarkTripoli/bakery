import { type ReactNode, useId } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { cn } from "@/lib/utils";

export type ArtifactLayoutNotice = {
  readonly id: string;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly actions?: ReactNode;
  readonly tone?: "information" | "warning" | "error" | "success";
};

export type ArtifactLayoutProps = {
  readonly title?: ReactNode;
  readonly variant?: "detail" | "unavailable";
  readonly description?: ReactNode;
  readonly eyebrow?: ReactNode;
  readonly versions?: ReactNode;
  readonly actions?: ReactNode;
  readonly banner?: ReactNode;
  readonly notices?: readonly ArtifactLayoutNotice[];
  readonly children: ReactNode;
  readonly comments?: ReactNode;
  readonly aside?: ReactNode;
  readonly evidence?: ReactNode;
  readonly "data-testid"?: string;
  readonly "data-artifact-retrieval-detail"?: string;
};

export function ArtifactLayout({
  title,
  variant = "detail",
  description,
  eyebrow,
  versions,
  actions,
  banner,
  notices = [],
  children,
  comments,
  aside,
  evidence,
  "data-testid": testId,
  "data-artifact-retrieval-detail": retrievalDetail,
}: ArtifactLayoutProps) {
  const titleId = useId();
  const hasTitle = title !== undefined && title !== null;
  return (
    <section
      className="flex min-w-0 flex-col gap-4 p-4 font-sans text-foreground md:p-6"
      aria-labelledby={hasTitle ? titleId : undefined}
      data-testid={testId}
      data-artifact-retrieval-detail={retrievalDetail}
      data-slot="artifact-layout"
      data-variant={variant}
      data-state="ready"
    >
      {hasTitle
        ? (
          <header className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div className="flex min-w-0 flex-col gap-1">
              {eyebrow ? <div>{eyebrow}</div> : null}
              <h1
                id={titleId}
                tabIndex={-1}
                className="m-0 text-xl font-semibold tracking-tight break-words text-foreground outline-none"
              >
                {title}
              </h1>
              {description
                ? (
                  <div className="text-sm text-muted-foreground">
                    {description}
                  </div>
                )
                : null}
            </div>
            {versions || actions
              ? (
                <div className="flex flex-wrap items-center gap-2">
                  {versions}
                  {actions}
                </div>
              )
              : null}
          </header>
        )
        : null}
      {notices.map((notice) => (
        <Alert
          key={notice.id}
          data-notice={notice.id}
          data-tone={notice.tone ?? "information"}
          role={notice.tone === "error" ? "alert" : "status"}
          variant={notice.tone === "error" ? "destructive" : "default"}
        >
          <AlertTitle>
            <h2 className="m-0 text-sm font-medium">{notice.title}</h2>
          </AlertTitle>
          <AlertDescription>{notice.description}</AlertDescription>
          {notice.actions
            ? (
              <div className="col-start-1 mt-2 flex flex-wrap items-center gap-2">
                {notice.actions}
              </div>
            )
            : null}
        </Alert>
      ))}
      {banner}
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)] items-start gap-6",
          "lg:has-[>aside]:grid-cols-[minmax(0,1fr)_var(--layout-inspector)]",
        )}
      >
        <div className="flex min-w-0 flex-col gap-4">
          {children}
          {evidence
            ? (
              <section className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground">
                {evidence}
              </section>
            )
            : null}
        </div>
        {aside
          ? (
            <aside className="flex min-w-0 flex-col gap-4">
              <div className="lg:sticky lg:top-4">{aside}</div>
              {comments}
            </aside>
          )
          : comments}
      </div>
    </section>
  );
}

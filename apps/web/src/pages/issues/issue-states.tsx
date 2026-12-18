import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  EmptyState,
  ErrorState,
  LoadingRows,
  NoAccessState,
} from "@/components/ui/list-state";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function IssueNoAccess({ page }: { readonly page: string }) {
  const { translate } = useI18n();
  return (
    <div data-state="no-access" data-testid="no-access">
      <NoAccessState
        body={translate("shell.states.noAccessDescription")}
        title={translate("shell.states.noAccessTitle", { page })}
      />
    </div>
  );
}

export type IssueStateAction = Readonly<{
  label: string;
  onClick: () => void;
}>;

export function IssueEmpty(
  { title, body, action, icon, testId }: {
    readonly title: string;
    readonly body: string;
    readonly action?: IssueStateAction | ReactNode;
    readonly icon?: ReactNode;
    readonly testId?: string;
  },
) {
  const button = action !== null && typeof action === "object" &&
      "onClick" in action && "label" in action
    ? (
      <Button
        className="pointer-coarse:h-11"
        onClick={(action as IssueStateAction).onClick}
        variant="outline"
      >
        {(action as IssueStateAction).label}
      </Button>
    )
    : action as ReactNode;
  return (
    <div data-state="empty" data-testid={testId}>
      <EmptyState action={button} body={body} icon={icon} title={title} />
    </div>
  );
}

export function IssueFailed(
  { title, body, retryLabel, onRetry, kind = "server-error" }: {
    readonly title: string;
    readonly body: string;
    readonly retryLabel: string;
    readonly onRetry: () => void;
    readonly kind?: "server-error" | "offline";
  },
) {
  return (
    <div
      data-failure={kind}
      data-slot="load-failed"
      data-state="load-failed"
    >
      <ErrorState
        body={body}
        onRetry={onRetry}
        retryLabel={retryLabel}
        title={title}
      />
    </div>
  );
}

export function IssueLoading(
  { label, rows }: { readonly label: string; readonly rows?: number },
) {
  return <LoadingRows label={label} rows={rows} />;
}

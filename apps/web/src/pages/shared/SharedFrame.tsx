import type { ReactNode } from "react";
import { Notice, PageCrumbs } from "@/components/page-layout";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { ShellActiveNavigation, ShellSlot } from "../../shell/shell-slots.tsx";

export function SharedFrame(
  { title, notice, testId, children, navigation = "work", crumb }: {
    title: ReactNode;
    notice: ReactNode;
    testId: string;
    children: ReactNode;
    navigation?: string;
    crumb?: string;
  },
) {
  const { translate } = useI18n();
  return (
    <>
      <ShellActiveNavigation id={navigation} />
      {crumb === undefined ? null : (
        <ShellSlot name="breadcrumbs">
          <PageCrumbs
            label={translate("shell.navigation.breadcrumb")}
            items={[{ label: crumb }]}
          />
        </ShellSlot>
      )}
      <div
        data-testid={testId}
        className="flex min-w-0 flex-col gap-8 font-sans text-foreground"
      >
        <PageHeader variant="list" flush title={title} />
        {notice === null ? null : <Notice tone="information">{notice}</Notice>}
        {children}
      </div>
    </>
  );
}

export function SharedLoading() {
  const { translate } = useI18n();
  return (
    <LoadingArea page>
      <div
        aria-busy="true"
        aria-label={translate("notifications.loading")}
        className="flex flex-col gap-2"
      >
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index} className="h-4 w-full" />
        ))}
      </div>
    </LoadingArea>
  );
}

export function SharedArrival({ children }: { children: ReactNode }) {
  return (
    <div aria-live="polite" role="status" className="sr-only">
      {children}
    </div>
  );
}

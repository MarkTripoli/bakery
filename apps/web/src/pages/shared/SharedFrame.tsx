import type { ReactNode } from "react";
import * as UI from "@bakery/ui";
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
          <UI.Breadcrumbs
            aria-label={translate("shell.navigation.breadcrumb")}
            items={[{ label: crumb }]}
          />
        </ShellSlot>
      )}
      <UI.Stack gap="spacious" data-testid={testId}>
        <UI.PageHeader variant="list" flush title={title} />
        {notice === null
          ? null
          : <UI.InlineNotice tone="information">{notice}</UI.InlineNotice>}
        {children}
      </UI.Stack>
    </>
  );
}

export function SharedLoading() {
  const { translate } = useI18n();
  return (
    <LoadingArea page>
      <UI.Stack
        aria-busy="true"
        aria-label={translate("notifications.loading")}
        gap="compact"
      >
        {Array.from({ length: 3 }).map((_, index) => (
          <UI.Skeleton key={index} shape="text" />
        ))}
      </UI.Stack>
    </LoadingArea>
  );
}

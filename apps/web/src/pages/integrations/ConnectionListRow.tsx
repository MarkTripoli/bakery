import type { MouseEvent, ReactNode } from "react";
import * as UI from "@bakery/ui";

export type ConnectionStatus = Readonly<{
  label: string;
  tone: UI.SettingsIndexRowTone;
}>;

export type ConnectionListRowProps = Readonly<{
  provider: string;
  providerName: string;
  title: ReactNode;
  purpose?: ReactNode;
  checked?: ReactNode;
  status?: ConnectionStatus;
  href?: string;
  onOpen?: () => void;
  manage?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
  testId?: string;
}>;

export function connectionTitle(text: string) {
  return (
    <UI.DataText title={text} truncate>
      {text}
    </UI.DataText>
  );
}

export function ConnectionListRow(
  {
    actions,
    below,
    checked,
    href,
    manage,
    onOpen,
    provider,
    providerName,
    purpose,
    status,
    testId,
    title,
  }: ConnectionListRowProps,
) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey ||
      event.altKey
    ) return;
    event.preventDefault();
    onOpen?.();
  };
  return (
    <div data-testid={testId} role="listitem">
      <UI.SettingsIndexRow
        action={manage}
        actions={actions}
        description={purpose}
        href={href}
        icon={<UI.ProviderMark name={providerName} provider={provider} />}
        meta={checked}
        onClick={href === undefined ? undefined : open}
        summary={status?.label}
        title={title}
        tone={status?.tone}
      />
      {below}
    </div>
  );
}

export function ConnectionList(
  { children, label, testId }: {
    readonly children: ReactNode;
    readonly label: string;
    readonly testId: string;
  },
) {
  return (
    <UI.Panel padding="flush">
      <UI.Stack aria-label={label} data-testid={testId} gap="none" role="list">
        {children}
      </UI.Stack>
    </UI.Panel>
  );
}

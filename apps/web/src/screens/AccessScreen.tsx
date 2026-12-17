import type { ReactNode } from "react";
import { ArrowRightIcon, LockIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { InlineLink } from "@/components/ui/inline-link";
import { PageFrame, PageTitle } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { ORGANIZATIONS_PATH } from "../app/auth-paths.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { PersonAvatar } from "./settings-kit/person-avatar.tsx";
import { SectionHeading } from "./settings-kit/section-heading.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import {
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";

export type AccessGroup = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly level: string;
};

export type ExternalAction = {
  readonly id: string;
  readonly title: string;
  readonly connection: string;
  readonly actions: readonly string[];
  readonly note: string;
};

export type AccessScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly organizationName: string;
  readonly displayName: string;
  readonly roleLabel: string | null;
  readonly noGrant: boolean;
  readonly groups: readonly AccessGroup[];
  readonly externalActions?: readonly ExternalAction[];
  readonly integrationsHref?: string;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

function AccessCard(
  { leading, title, description, trailing, children }: Readonly<{
    leading?: ReactNode;
    title: ReactNode;
    description?: ReactNode;
    trailing?: ReactNode;
    children?: ReactNode;
  }>,
) {
  return (
    <Card className="gap-3" data-slot="access-card" size="sm">
      <div className="flex min-w-0 items-center gap-3 px-(--card-spacing)">
        {leading}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">{title}</span>
          {description
            ? (
              <span className="text-sm text-muted-foreground">
                {description}
              </span>
            )
            : null}
        </span>
        {trailing}
      </div>
      {children
        ? (
          <div className="flex min-w-0 flex-col gap-2 px-(--card-spacing)">
            {children}
          </div>
        )
        : null}
    </Card>
  );
}

export function AccessScreen(
  {
    async,
    displayName,
    externalActions = [],
    groups,
    integrationsHref,
    noGrant,
    onRefresh,
    onReload,
    onRetry,
    organizationName,
    roleLabel,
  }: AccessScreenProps,
) {
  const { translate } = useI18n();
  const help: ReactNode = (
    <div
      className="flex min-w-0 items-start gap-3 rounded-lg border p-4"
      data-testid="access-help"
    >
      <LockIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="text-sm font-medium text-foreground">
          {translate("access.help.title")}
        </div>
        <div className="text-sm text-muted-foreground">
          {translate("access.help.description")}
        </div>
      </div>
    </div>
  );
  return (
    <PageFrame data-testid="access-settings" className="max-w-[760px]">
      <PageTitle
        subtitle={organizationName === ""
          ? translate("access.description.noOrganization")
          : translate("access.description", {
            organization: organizationName,
          })}
        title={translate("access.title")}
      />
      <SecurityAsyncBoundary
        emptyAction={
          <RouterLink to={ORGANIZATIONS_PATH}>
            {translate("core.actions.switchOrganization")}
          </RouterLink>
        }
        emptyDescription={translate("access.empty.description")}
        emptyTitle={translate("access.empty.title")}
        kind={async}
        onRefresh={onRefresh}
        onReload={onReload}
        onRetry={onRetry}
      >
        {noGrant
          ? (
            <SettingsEmpty
              action={
                <Button
                  className="pointer-coarse:h-11"
                  onClick={onRefresh}
                  variant="outline"
                >
                  {translate("access.refresh")}
                </Button>
              }
              data-testid="access-no-grant"
              description={translate("access.noGrant.description")}
              title={translate("access.noGrant.title")}
            />
          )
          : (
            <>
              <AccessCard
                description={translate("access.role.description")}
                leading={<PersonAvatar name={displayName} size="large" />}
                title={roleLabel ?? translate("access.role.none")}
                trailing={roleLabel === null
                  ? undefined
                  : (
                    <ToneBadge tone="success">
                      {translate("access.role.active")}
                    </ToneBadge>
                  )}
              />
              <section className="flex min-w-0 flex-col gap-2">
                <SectionHeading>
                  {translate("access.groups.heading")}
                </SectionHeading>
                <Card className="gap-0 py-0" size="sm">
                  <ul
                    aria-label={translate("access.groups.label")}
                    className="m-0 flex list-none flex-col p-0"
                  >
                    {groups.map((group) => (
                      <li
                        className="flex min-w-0 items-center gap-3 border-b px-4 py-3 last:border-b-0"
                        key={group.id}
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="text-sm font-medium text-foreground">
                            {group.title}
                          </span>
                          <span className="text-sm text-muted-foreground">
                            {group.description}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm text-muted-foreground">
                          {group.level}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Card>
              </section>
              {externalActions.length > 0
                ? (
                  <section className="flex min-w-0 flex-col gap-2">
                    <SectionHeading>
                      {translate("access.external.heading")}
                    </SectionHeading>
                    {integrationsHref
                      ? (
                        <InlineLink
                          className="relative inline-flex w-fit items-center gap-1 text-primary-hover pointer-coarse:scroll-mb-24 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3"
                          href={integrationsHref}
                        >
                          {translate("access.external.link")}
                          <ArrowRightIcon
                            aria-hidden="true"
                            className="size-4"
                          />
                        </InlineLink>
                      )
                      : null}
                    {externalActions.map((action) => (
                      <AccessCard
                        description={action.connection}
                        key={action.id}
                        title={action.title}
                      >
                        <div className="flex flex-wrap gap-2">
                          {action.actions.map((name) => (
                            <Badge key={name} variant="secondary">{name}</Badge>
                          ))}
                        </div>
                        <p className="m-0 text-xs text-muted-foreground">
                          {action.note}
                        </p>
                      </AccessCard>
                    ))}
                  </section>
                )
                : null}
              {help}
            </>
          )}
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}

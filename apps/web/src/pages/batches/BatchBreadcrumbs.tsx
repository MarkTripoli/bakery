import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ShellSlot } from "../../shell/shell-slots.tsx";

type Crumb = Readonly<{ label: string; href?: string }>;

export function BatchBreadcrumbs({ current }: { current?: string }) {
  const { translate } = useI18n();
  const items: Crumb[] = [
    { label: translate("tasks.tabs.tasks" as never), href: "/tasks" },
    { label: translate("issues.title" as never), href: "/tasks/issues" },
    current === undefined ? { label: translate("batches.title" as never) } : {
      label: translate("batches.title" as never),
      href: "/tasks/issues/batches",
    },
    ...(current === undefined ? [] : [{ label: current }]),
  ];
  return (
    <ShellSlot name="breadcrumbs">
      <Breadcrumb
        aria-label={translate("shell.navigation.breadcrumb" as never)}
      >
        <BreadcrumbList>
          {items.map((item, index) => {
            const last = index === items.length - 1;
            return (
              <Fragment key={item.label + String(index)}>
                <BreadcrumbItem>
                  {last || item.href === undefined
                    ? (
                      <BreadcrumbPage aria-current={last ? "page" : undefined}>
                        {item.label}
                      </BreadcrumbPage>
                    )
                    : (
                      <BreadcrumbLink asChild>
                        <Link to={item.href}>{item.label}</Link>
                      </BreadcrumbLink>
                    )}
                </BreadcrumbItem>
                {last ? null : <BreadcrumbSeparator />}
              </Fragment>
            );
          })}
        </BreadcrumbList>
      </Breadcrumb>
    </ShellSlot>
  );
}

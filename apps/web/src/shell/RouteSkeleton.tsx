import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type PageSkeletonHead,
  pageSkeletonHeadFor,
} from "./page-skeleton-head.ts";
import { pageSkeletonVariantFor } from "./page-skeleton-variant.ts";

function Heading({ head }: { readonly head: PageSkeletonHead }) {
  const { translate } = useI18n();
  if (head.frame === "page") {
    return (
      <UI.PageHeader
        flush
        subtitle={head.subtitle === undefined
          ? undefined
          : translate(head.subtitle)}
        title={translate(head.title)}
        variant="list"
      />
    );
  }
  if (head.subtitle === undefined) {
    return (
      <UI.Stack gap="compact">
        <UI.Heading level="page">{translate(head.title)}</UI.Heading>
        <UI.Skeleton shape="text" />
      </UI.Stack>
    );
  }
  return (
    <UI.AuthHeading
      description={translate(head.subtitle)}
      title={translate(head.title)}
    />
  );
}

export function RouteSkeleton({ pathname }: { readonly pathname: string }) {
  const { translate } = useI18n();
  const head = pageSkeletonHeadFor(pathname);
  const skeleton = (
    <UI.PageSkeleton
      heading={head === null ? undefined : <Heading head={head} />}
      label={translate("shell.states.loadingTitle")}
      variant={pageSkeletonVariantFor(pathname)}
    />
  );
  return head?.frame === "settings"
    ? (
      <UI.SettingsContent variant={head.column ?? "default"}>
        {skeleton}
      </UI.SettingsContent>
    )
    : skeleton;
}

import { PageTitle } from "@/components/page-layout";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "./offline-read.tsx";
import {
  type PageSkeletonHead,
  pageSkeletonHeadFor,
} from "./page-skeleton-head.ts";
import {
  type PageSkeletonVariant,
  pageSkeletonVariantFor,
} from "./page-skeleton-variant.ts";

const TEXT = "h-5 w-[min(100%,32ch)]";
const CONTROL = "h-9 w-30 max-w-full";
const ROW = "h-11 w-full";
const SURFACE = "h-40 w-full";
const PAIR =
  "grid grid-cols-[repeat(auto-fit,minmax(min(100%,12.5rem),1fr))] items-center gap-3";

const rows = (count: number) =>
  Array.from({ length: count }, (_, index) => index);

function TableBody() {
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Skeleton className={CONTROL} />
        <Skeleton className={CONTROL} />
      </div>
      {rows(8).map((index) => <Skeleton className={ROW} key={index} />)}
    </>
  );
}

function DetailBody() {
  return (
    <>
      {rows(5).map((index) => (
        <div className={PAIR} key={index}>
          <Skeleton className={TEXT} />
          <Skeleton className={TEXT} />
        </div>
      ))}
      <Skeleton className={SURFACE} />
    </>
  );
}

function SettingsBody() {
  return (
    <>
      <Skeleton className={TEXT} />
      {rows(4).map((index) => (
        <div className={PAIR} key={index}>
          <Skeleton className={TEXT} />
          <Skeleton className={CONTROL} />
        </div>
      ))}
    </>
  );
}

function TaskBody() {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-6">
      <div className="flex flex-col gap-3">
        {rows(6).map((index) => <Skeleton className={TEXT} key={index} />)}
      </div>
      <Skeleton className={SURFACE} />
    </div>
  );
}

const BODIES: Record<PageSkeletonVariant, () => React.JSX.Element> = {
  table: TableBody,
  detail: DetailBody,
  settings: SettingsBody,
  task: TaskBody,
};

function Heading({ head }: { readonly head: PageSkeletonHead }) {
  const { translate } = useI18n();
  if (head.frame !== "page" && head.subtitle === undefined) {
    return (
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
          {translate(head.title)}
        </h1>
        <Skeleton className={TEXT} />
      </div>
    );
  }
  if (head.frame === "settings" && head.subtitle !== undefined) {
    return (
      <div className="flex flex-col gap-1 pt-6 pb-4 max-[743px]:border-b max-[743px]:border-border max-[743px]:pt-3">
        <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
          {translate(head.title)}
        </h1>
        <p className="m-0 text-sm text-muted-foreground">
          {translate(head.subtitle)}
        </p>
      </div>
    );
  }
  return (
    <PageTitle
      className="mb-3"
      subtitle={head.subtitle === undefined
        ? undefined
        : translate(head.subtitle)}
      title={translate(head.title)}
    />
  );
}

function OfflineRoute({ head }: { readonly head: PageSkeletonHead | null }) {
  const { translate } = useI18n();
  return (
    <div className="flex flex-col gap-4 font-sans">
      {head === null
        ? null
        : (
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            {translate(head.title)}
          </h1>
        )}
      <OfflineRead page />
    </div>
  );
}

export function RouteSkeleton({ pathname }: { readonly pathname: string }) {
  const { translate } = useI18n();
  const offline = useOffline();
  const head = pageSkeletonHeadFor(pathname);
  const variant = pageSkeletonVariantFor(pathname);
  const Body = BODIES[variant];
  const skeleton = offline ? <OfflineRoute head={head} /> : (
    <div
      aria-busy="true"
      aria-label={translate("shell.states.loadingTitle")}
      className="flex min-w-0 flex-col gap-3 font-sans"
      data-slot="page-skeleton"
      data-variant={variant}
      role="status"
    >
      {head === null
        ? (
          <Skeleton
            className={`${CONTROL} mb-3`}
            data-slot="page-skeleton-title"
          />
        )
        : <Heading head={head} />}
      <Body />
    </div>
  );
  return head?.frame === "settings"
    ? (
      <div className="flex min-w-0 max-w-[47.5rem] flex-col gap-7">
        {skeleton}
      </div>
    )
    : skeleton;
}

import { PageHeader } from "@/components/ui/page-header";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type MachinesFixtureState =
  | "default"
  | "ready"
  | "loading"
  | "empty"
  | "error"
  | "forbidden"
  | "stale"
  | "offline"
  | "reconnecting"
  | "expired"
  | "revoked"
  | "unavailable"
  | "accepted"
  | "complete"
  | "detail";

const enrollmentState = {
  accepted: "start",
  complete: "connected",
} as const;

const LIST_ROWS = ["mac", "build"] as const;

export function MachinesFixture() {
  const { translate } = useI18n();
  const text = (key: string) => translate(key as never);
  const state = globalThis.location.pathname.split("/").at(-1) as
    | MachinesFixtureState
    | undefined;
  if (state === "detail") {
    return (
      <div
        className="flex flex-col gap-4 p-6"
        data-slot="machines-fixture"
        data-state="detail"
      >
        <PageHeader
          variant="list"
          flush
          title={text("workerDetail.name")}
          subtitle={text("workerDetail.platform")}
        />
        <section className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">{text("workerDetail.title")}</h2>
          <p className="text-sm text-muted-foreground">
            {text("workerDetail.state.ready")}
          </p>
        </section>
      </div>
    );
  }
  if (state === "accepted" || state === "complete") {
    const stage = enrollmentState[state];
    return (
      <div
        className="flex flex-col gap-4 p-6"
        data-slot="machines-fixture"
        data-state={stage}
      >
        <PageHeader
          variant="list"
          flush
          title={text("workerEnrollment.title")}
          subtitle={text("workerEnrollment.subtitle")}
        />
        <ol className="flex flex-col gap-3">
          {(["prepare", "open", "token", "listen"] as const).map((step) => (
            <li key={step} className="flex flex-col gap-1">
              <h2 className="text-sm font-medium">
                {text(`workerEnrollment.${step}`)}
              </h2>
              <p className="text-sm text-muted-foreground">
                {text(`workerEnrollment.${step}Hint`)}
              </p>
            </li>
          ))}
        </ol>
        <p role="status" className="text-sm">
          {text(`workerEnrollment.state.${stage}`)}
        </p>
      </div>
    );
  }
  const listState = state === "default" || state === undefined
    ? "ready"
    : state;
  return (
    <div
      className="flex flex-col gap-4 p-6"
      data-slot="machines-fixture"
      data-state={listState}
    >
      <PageHeader
        variant="list"
        flush
        title={text("workerList.title")}
        subtitle={text("workerList.subtitle")}
      />
      <p
        role="status"
        aria-busy={listState === "loading" || undefined}
        className="text-sm text-muted-foreground"
      >
        {text(`workerList.state.${listState}`)}
      </p>
      {listState === "ready"
        ? (
          <ul
            className="flex flex-col divide-y divide-border"
            aria-label={text("workerList.title")}
          >
            {LIST_ROWS.map((row) => (
              <li key={row} className="flex flex-col gap-0.5 py-3">
                <h2 className="text-sm font-medium">
                  {text(`workerList.${row}.name`)}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {text(`workerList.${row}.platform`)}
                </p>
              </li>
            ))}
          </ul>
        )
        : null}
    </div>
  );
}

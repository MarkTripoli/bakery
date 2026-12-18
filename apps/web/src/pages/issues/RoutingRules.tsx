import { useId } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Notice } from "@/components/page-layout";
import { cn } from "@/lib/utils";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import {
  emptyRow,
  MAX_RULES,
  type RepositoryFacts,
  type RuleProblem,
  type RuleRow,
} from "./routing-model.ts";

export type LabelChoices =
  | { readonly state: "loading" }
  | { readonly state: "error"; readonly retry: () => void }
  | {
    readonly state: "ready";
    readonly items: readonly { readonly id: string; readonly name: string }[];
  };

export function RoutingRules(
  {
    rows,
    onChange,
    disabled,
    home,
    labels,
    repositories,
    repositoryName,
    problems,
  }: {
    readonly rows: readonly RuleRow[];
    readonly onChange: (rows: RuleRow[]) => void;
    readonly disabled: boolean;
    readonly home: string;
    readonly labels: LabelChoices;
    readonly repositories: ReadonlyMap<string, RepositoryFacts>;
    readonly repositoryName: (id: string) => string;
    readonly problems: ReadonlyMap<string, RuleProblem>;
  },
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const offline = useOffline();
  const id = useId();
  const known = labels.state === "ready" ? labels.items : [];
  const labelOptions = (row: RuleRow) => {
    const options = known.map((label) => ({
      label: label.name,
      value: label.id,
    }));
    if (
      row.labelId !== "" && !known.some((label) => label.id === row.labelId)
    ) {
      options.unshift({ label: row.labelName, value: row.labelId });
    }
    return [
      {
        label: translate("issues.settings.routing.label.choose" as never),
        value: "",
      },
      ...options,
    ];
  };
  const repositoryOptions = (row: RuleRow) => {
    const options = [...repositories.values()]
      .filter((facts) =>
        (!facts.archived && facts.role !== null) ||
        facts.id === row.repositoryId
      )
      .map((facts) => ({
        label: repositoryName(facts.id),
        value: facts.id,
      }));
    return [
      {
        label: translate("issues.settings.routing.repository.choose" as never),
        value: "",
      },
      ...options,
    ];
  };
  const change = (key: string, patch: Partial<RuleRow>) =>
    onChange(rows.map((row) => row.key === key ? { ...row, ...patch } : row));
  const full = rows.length >= MAX_RULES;

  return (
    <section
      className="flex flex-col gap-4"
      data-testid="issue-settings-routing"
    >
      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-base font-medium">
          {translate("issues.settings.routing.title" as never)}
        </h2>
        <p className="m-0 text-sm">
          {translate("issues.settings.routing.home" as never, {
            repository: home,
          })}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="m-0 text-sm font-medium">
          {translate("issues.settings.routing.byLabel" as never)}
        </h3>
        {labels.state === "error"
          ? (
            <Notice
              tone="warning"
              action={
                <Button
                  className="pointer-coarse:h-11"
                  variant="outline"
                  onClick={labels.retry}
                  type="button"
                >
                  {translate("issues.settings.routing.labels.retry" as never)}
                </Button>
              }
            >
              {translate("issues.settings.routing.labels.error" as never)}
            </Notice>
          )
          : null}
        {offline && !disabled && labels.state === "loading" && rows.length > 0
          ? <OfflineRead />
          : null}
        {rows.length === 0
          ? (
            <p className="m-0 text-sm text-muted-foreground">
              {translate("issues.settings.routing.none" as never)}
            </p>
          )
          : (
            <ul className="m-0 flex list-none flex-col gap-4 p-0">
              {rows.map((row, index) => {
                const problem = problems.get(row.key) ?? null;
                const role = repositories.get(row.repositoryId)?.role ?? null;
                const labelId = `${id}-${row.key}-label`;
                const repositoryId = `${id}-${row.key}-repository`;
                const remove = () =>
                  onChange(rows.filter((one) => one.key !== row.key));
                const removeLabel = translate(
                  "issues.settings.routing.remove" as never,
                  { number: index + 1 },
                );
                return (
                  <li
                    className="flex flex-col gap-2"
                    key={row.key}
                    data-testid="routing-rule"
                  >
                    <div
                      className={cn(
                        "flex gap-2",
                        phone ? "flex-col" : "flex-row flex-wrap items-end",
                      )}
                      {...(phone ? {} : { "data-ui-region": "routing-rule" })}
                    >
                      <div className="flex min-w-0 flex-col gap-2">
                        <Label htmlFor={labelId}>
                          {translate("issues.settings.routing.label" as never)}
                        </Label>
                        <NativeSelect
                          aria-describedby={problem === "duplicate"
                            ? `routing-problem-${row.key}`
                            : undefined}
                          aria-invalid={problem === "duplicate" || undefined}
                          disabled={disabled || labels.state === "loading"}
                          id={labelId}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            const picked = labelOptions(row).find((option) =>
                              option.value === value
                            );
                            change(row.key, {
                              labelId: value,
                              labelName: value === ""
                                ? ""
                                : picked?.label ?? "",
                            });
                          }}
                          value={row.labelId}
                        >
                          {labelOptions(row).map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </NativeSelect>
                      </div>
                      <div className="flex min-w-0 flex-col gap-2">
                        <Label htmlFor={repositoryId}>
                          {translate(
                            "issues.settings.routing.repository" as never,
                          )}
                        </Label>
                        <NativeSelect
                          aria-describedby={problem !== null &&
                              problem !== "duplicate"
                            ? `routing-problem-${row.key}`
                            : undefined}
                          aria-invalid={(problem !== null &&
                            problem !== "duplicate") ||
                            undefined}
                          disabled={disabled}
                          id={repositoryId}
                          onChange={(event) =>
                            change(row.key, {
                              repositoryId: event.currentTarget.value,
                            })}
                          value={row.repositoryId}
                        >
                          {repositoryOptions(row).map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </NativeSelect>
                      </div>
                      <span className="text-sm text-muted-foreground md:pb-2">
                        {role === null
                          ? ""
                          : translate("issues.settings.routing.role" as never, {
                            role,
                          })}
                      </span>
                      {phone
                        ? (
                          <Button
                            className="self-start pointer-coarse:h-11"
                            data-ui-region="routing-rule-remove"
                            aria-label={removeLabel}
                            disabled={disabled}
                            onClick={remove}
                            type="button"
                            variant="ghost"
                          >
                            {translate(
                              "issues.settings.routing.removeShort" as never,
                            )}
                          </Button>
                        )
                        : (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  aria-label={removeLabel}
                                  className="pointer-coarse:size-11"
                                  disabled={disabled}
                                  onClick={remove}
                                  size="icon-sm"
                                  type="button"
                                  variant="ghost"
                                >
                                  <XIcon aria-hidden="true" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>
                                {translate(
                                  "issues.settings.routing.removeShort" as never,
                                )}
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                    </div>
                    {problem === null ? null : (
                      <p
                        className="m-0 text-xs text-destructive"
                        id={`routing-problem-${row.key}`}
                        role="alert"
                      >
                        {translate(
                          `issues.settings.routing.problem.${problem}` as never,
                          {
                            repository: repositoryName(row.repositoryId),
                          },
                        )}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            className="pointer-coarse:h-11"
            disabled={disabled || full}
            onClick={() => onChange([...rows, emptyRow()])}
            type="button"
            variant="outline"
          >
            {translate("issues.settings.routing.add" as never)}
          </Button>
          {full
            ? (
              <span className="text-sm text-muted-foreground">
                {translate("issues.settings.routing.full" as never, {
                  max: MAX_RULES,
                })}
              </span>
            )
            : null}
        </div>
        <p className="m-0 text-sm text-muted-foreground">
          {translate("issues.settings.routing.help" as never, {
            repository: home,
          })}
        </p>
      </div>
    </section>
  );
}

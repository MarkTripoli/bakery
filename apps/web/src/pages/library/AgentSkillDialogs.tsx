import { type ReactNode, useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import {
  skillsQueryOptions,
  skillVersionsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  freeBindingName,
  offeredSkills,
  type SkillBindings,
  type SkillRow,
  withBinding,
} from "./agent-skills-state.ts";
import { belongsToWords } from "./skills-state.ts";

const SEARCH_REST_MS = 300;
const PAGE_SIZE = 100;

type DialogFrame = {
  readonly agentName: string;
  readonly currentRevision: number;
  readonly nextRevision: number;
  readonly noneInUse: boolean;
  readonly pending: boolean;
  readonly notice: ReactNode;
  readonly onClose: () => void;
};

export function SkillChangeNotes(
  { agentName, currentRevision, noneInUse }: Pick<
    DialogFrame,
    "agentName" | "currentRevision" | "noneInUse"
  >,
) {
  const { translate } = useI18n();
  return (
    <UI.Text variant="muted">
      {noneInUse
        ? translate("library.agent.skills.dialog.noneInUse", {
          agent: agentName,
          current: currentRevision,
        })
        : translate("library.agent.skills.dialog.runs", {
          current: currentRevision,
        })}
    </UI.Text>
  );
}

export function ChooseVersionDialog(
  { row, bindings, onSave, ...frame }: DialogFrame & {
    readonly row: SkillRow;
    readonly bindings: SkillBindings;
    readonly onSave: (next: SkillBindings) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const skill = row.skill;
  const versions = useInfiniteQuery(
    skillVersionsQueryOptions(api, scope, skill?.id ?? "", PAGE_SIZE),
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  if (skill === null) return null;
  const skillName = skill.name;
  const published = (versions.data?.pages.flatMap((page) => page.items) ?? [])
    .filter((version) => version.status === "published")
    .sort((a, b) => b.revision - a.revision);
  const date = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );
  const chosen = picked === null || picked === row.versionId ? null : picked;
  const chosenVersion = published.find((version) => version.id === chosen);
  return (
    <UI.Dialog
      open
      onOpenChange={(next) => !next && !frame.pending && frame.onClose()}
      state={frame.pending ? "submitting" : "open"}
      title={translate("library.agent.skills.dialog.choose.title", {
        skill: skillName,
        agent: frame.agentName,
      })}
      variant="form"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (chosen === null) {
            setTried(true);
            return;
          }
          onSave(withBinding(bindings, row.bindingName, chosen));
        }}
      >
        <UI.Stack gap="standard">
          {versions.isPending
            ? (
              <LoadingArea>
                <UI.Skeleton shape="row" />
              </LoadingArea>
            )
            : versions.isError
            ? (
              <UI.InlineNotice tone="error">
                {translate("library.agent.skills.dialog.choose.failed", {
                  skill: skillName,
                })}
              </UI.InlineNotice>
            )
            : published.length === 0
            ? (
              <UI.Text variant="muted">
                {translate("library.agent.skills.dialog.choose.empty", {
                  skill: skillName,
                })}
              </UI.Text>
            )
            : (
              <UI.Stack
                gap="compact"
                role="radiogroup"
                aria-label={translate(
                  "library.agent.skills.dialog.choose.legend",
                  { skill: skillName },
                )}
              >
                {published.map((version) => (
                  <UI.PresetOption
                    key={version.id}
                    checked={(picked ?? row.versionId) === version.id}
                    description={version.id === row.versionId
                      ? translate("library.agent.skills.dialog.choose.usedNow")
                      : undefined}
                    disabled={frame.pending}
                    name="agent-skill-version"
                    onChange={() => setPicked(version.id)}
                    title={translate(
                      "library.agent.skills.dialog.choose.option",
                      {
                        version: version.revision,
                        date: date(version.publishedAt ?? version.createdAt),
                      },
                    )}
                    value={version.id}
                  />
                ))}
              </UI.Stack>
            )}
          {tried && chosen === null
            ? (
              <UI.Text variant="caption" role="alert">
                {translate("library.agent.skills.dialog.choose.nothing")}
              </UI.Text>
            )
            : null}
          <UI.Text>
            {chosenVersion === undefined
              ? translate("library.agent.skills.dialog.use.bodyChosen", {
                agent: frame.agentName,
                next: frame.nextRevision,
                current: frame.currentRevision,
                skill: skillName,
              })
              : translate("library.agent.skills.dialog.use.body", {
                agent: frame.agentName,
                next: frame.nextRevision,
                current: frame.currentRevision,
                skill: skillName,
                version: chosenVersion.revision,
              })}
          </UI.Text>
          <SkillChangeNotes {...frame} />
          {frame.notice}
          <UI.Inline gap="compact">
            <UI.Button
              variant="secondary"
              disabled={frame.pending}
              onClick={frame.onClose}
            >
              {translate("core.actions.cancel")}
            </UI.Button>
            <UI.Button type="submit" variant="primary" disabled={frame.pending}>
              {translate("library.agent.skills.dialog.save")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      </form>
    </UI.Dialog>
  );
}

export function AddSkillDialog(
  { rows, bindings, onSave, ...frame }: DialogFrame & {
    readonly rows: readonly SkillRow[];
    readonly bindings: SkillBindings;
    readonly onSave: (next: SkillBindings) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const [typed, setTyped] = useState("");
  const [rested, setRested] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setRested(typed.trim()), SEARCH_REST_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const skills = useInfiniteQuery(
    skillsQueryOptions(
      api,
      scope,
      rested === "" ? {} : { q: rested },
      PAGE_SIZE,
    ),
  );
  const offered = offeredSkills(
    skills.data?.pages.flatMap((page) => page.items) ?? [],
    rows,
  );
  const chosen = offered.find((skill) => skill.id === picked) ?? null;
  return (
    <UI.Dialog
      open
      onOpenChange={(next) => !next && !frame.pending && frame.onClose()}
      state={frame.pending ? "submitting" : "open"}
      title={translate("library.agent.skills.dialog.add.title", {
        agent: frame.agentName,
      })}
      variant="form"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (chosen === null || chosen.activeVersionId === null) {
            setTried(true);
            return;
          }
          onSave(
            withBinding(
              bindings,
              freeBindingName(bindings, chosen.slug),
              chosen.activeVersionId,
            ),
          );
        }}
      >
        <UI.Stack gap="standard">
          <UI.SearchField
            clearLabel={translate("core.actions.clearSearch")}
            aria-label={translate("library.agent.skills.dialog.add.find")}
            id="agent-skill-find"
            maxLength={200}
            onChange={(event) => setTyped(event.currentTarget.value)}
            placeholder={translate("library.agent.skills.dialog.add.find")}
            value={typed}
          />
          {skills.isPending
            ? (
              <LoadingArea>
                <UI.Skeleton shape="row" />
              </LoadingArea>
            )
            : skills.isError
            ? (
              <UI.InlineNotice tone="error">
                {translate("library.agent.skills.dialog.add.failed")}
              </UI.InlineNotice>
            )
            : offered.length === 0
            ? (
              <UI.Text variant="muted">
                {translate("library.agent.skills.dialog.add.none")}
              </UI.Text>
            )
            : (
              <UI.Stack
                gap="compact"
                role="radiogroup"
                aria-label={translate("library.agent.skills.dialog.add.legend")}
              >
                {offered.map((skill) => {
                  const belongs = belongsToWords(skill.scope);
                  return (
                    <UI.PresetOption
                      key={skill.id}
                      checked={picked === skill.id}
                      description={translate(
                        "library.agent.skills.dialog.add.option",
                        {
                          belongsTo: translate(belongs.key),
                          version: skill.activeRevision ?? 0,
                        },
                      )}
                      disabled={frame.pending}
                      name="agent-skill-add"
                      onChange={() => setPicked(skill.id)}
                      title={skill.name}
                      value={skill.id}
                    />
                  );
                })}
              </UI.Stack>
            )}
          {tried && chosen === null
            ? (
              <UI.Text variant="caption" role="alert">
                {translate("library.agent.skills.dialog.add.nothing")}
              </UI.Text>
            )
            : null}
          <UI.Text variant="caption">
            {translate("library.agent.skills.dialog.add.note", {
              agent: frame.agentName,
            })}
          </UI.Text>
          <UI.Text>
            {translate("library.agent.skills.dialog.add.body", {
              agent: frame.agentName,
              next: frame.nextRevision,
              current: frame.currentRevision,
            })}
          </UI.Text>
          {frame.noneInUse ? <SkillChangeNotes {...frame} /> : null}
          {frame.notice}
          <UI.Inline gap="compact">
            <UI.Button
              variant="secondary"
              disabled={frame.pending}
              onClick={frame.onClose}
            >
              {translate("core.actions.cancel")}
            </UI.Button>
            <UI.Button type="submit" variant="primary" disabled={frame.pending}>
              {translate("library.agent.skills.dialog.add.confirm")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      </form>
    </UI.Dialog>
  );
}

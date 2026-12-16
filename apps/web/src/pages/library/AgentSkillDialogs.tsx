import { type ReactNode, useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { PresetOption, SearchField } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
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
    <p className="text-sm text-foreground/70">
      {noneInUse
        ? translate("library.agent.skills.dialog.noneInUse", {
          agent: agentName,
          current: currentRevision,
        })
        : translate("library.agent.skills.dialog.runs", {
          current: currentRevision,
        })}
    </p>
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
    <Dialog
      open
      onOpenChange={(next) => !next && !frame.pending && frame.onClose()}
    >
      <DialogContent
        aria-busy={frame.pending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {translate("library.agent.skills.dialog.choose.title", {
              skill: skillName,
              agent: frame.agentName,
            })}
          </DialogTitle>
        </DialogHeader>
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
          <div className="flex flex-col gap-4">
            {versions.isPending
              ? (
                <LoadingArea>
                  <Skeleton className="h-10 w-full" />
                </LoadingArea>
              )
              : versions.isError
              ? (
                <ArtifactNotice tone="error">
                  {translate("library.agent.skills.dialog.choose.failed", {
                    skill: skillName,
                  })}
                </ArtifactNotice>
              )
              : published.length === 0
              ? (
                <p className="text-sm text-foreground/70">
                  {translate("library.agent.skills.dialog.choose.empty", {
                    skill: skillName,
                  })}
                </p>
              )
              : (
                <div
                  className="flex flex-col gap-2"
                  role="radiogroup"
                  aria-label={translate(
                    "library.agent.skills.dialog.choose.legend",
                    { skill: skillName },
                  )}
                >
                  {published.map((version) => (
                    <PresetOption
                      key={version.id}
                      checked={(picked ?? row.versionId) === version.id}
                      description={version.id === row.versionId
                        ? translate(
                          "library.agent.skills.dialog.choose.usedNow",
                        )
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
                </div>
              )}
            {tried && chosen === null
              ? (
                <p className="text-xs text-foreground/70" role="alert">
                  {translate("library.agent.skills.dialog.choose.nothing")}
                </p>
              )
              : null}
            <p className="text-sm">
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
            </p>
            <SkillChangeNotes {...frame} />
            {frame.notice}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={frame.pending}
                onClick={frame.onClose}
              >
                {translate("core.actions.cancel")}
              </Button>
              <Button type="submit" disabled={frame.pending}>
                {translate("library.agent.skills.dialog.save")}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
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
    <Dialog
      open
      onOpenChange={(next) => !next && !frame.pending && frame.onClose()}
    >
      <DialogContent
        aria-busy={frame.pending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {translate("library.agent.skills.dialog.add.title", {
              agent: frame.agentName,
            })}
          </DialogTitle>
        </DialogHeader>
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
          <div className="flex flex-col gap-4">
            <SearchField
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
                  <Skeleton className="h-10 w-full" />
                </LoadingArea>
              )
              : skills.isError
              ? (
                <ArtifactNotice tone="error">
                  {translate("library.agent.skills.dialog.add.failed")}
                </ArtifactNotice>
              )
              : offered.length === 0
              ? (
                <p className="text-sm text-foreground/70">
                  {translate("library.agent.skills.dialog.add.none")}
                </p>
              )
              : (
                <div
                  className="flex flex-col gap-2"
                  role="radiogroup"
                  aria-label={translate(
                    "library.agent.skills.dialog.add.legend",
                  )}
                >
                  {offered.map((skill) => {
                    const belongs = belongsToWords(skill.scope);
                    return (
                      <PresetOption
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
                </div>
              )}
            {tried && chosen === null
              ? (
                <p className="text-xs text-foreground/70" role="alert">
                  {translate("library.agent.skills.dialog.add.nothing")}
                </p>
              )
              : null}
            <p className="text-xs text-foreground/70">
              {translate("library.agent.skills.dialog.add.note", {
                agent: frame.agentName,
              })}
            </p>
            <p className="text-sm">
              {translate("library.agent.skills.dialog.add.body", {
                agent: frame.agentName,
                next: frame.nextRevision,
                current: frame.currentRevision,
              })}
            </p>
            {frame.noneInUse ? <SkillChangeNotes {...frame} /> : null}
            {frame.notice}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={frame.pending}
                onClick={frame.onClose}
              >
                {translate("core.actions.cancel")}
              </Button>
              <Button type="submit" disabled={frame.pending}>
                {translate("library.agent.skills.dialog.add.confirm")}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

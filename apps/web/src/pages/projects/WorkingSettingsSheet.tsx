import { type ReactNode, useId, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StackedRow } from "@/components/ui/data-table";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
import type {
  RepositoryProfileResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LINK_SLOT, withLink } from "../with-link.tsx";
import {
  baseBranchOf,
  branchesOf,
  fixesBranches,
  folderOf,
  isCheckMade,
  newestFirst,
  nextRevision,
  parseBranches,
  rulesInForce,
  sameRules,
  settingsProblem,
  usesOtherBranches,
} from "./repository-state.ts";
import { useRepositorySettings } from "./use-repository-settings.ts";

/**
 * The working settings of one repository (design-ux, #65): which branches
 * Bakery may work from and, under Advanced, the folder. Saving makes the next
 * version and puts it in use; earlier versions are listed with "Use version".
 * The version number is worked out here and never typed.
 */
export function WorkingSettingsSheet(
  { repository, profiles, active, canManage, offline, onClose }: Readonly<{
    repository: RepositoryResponse;
    profiles: readonly RepositoryProfileResponse[];
    active: RepositoryProfileResponse | null;
    canManage: boolean;
    offline: boolean;
    onClose: () => void;
  }>,
) {
  const { translate, locale, timeZone } = useI18n();
  const id = useId();
  const settings = useRepositorySettings(repository);
  const [branchText, setBranchText] = useState(
    () =>
      (active === null ? [repository.defaultBranch] : branchesOf(active.config))
        .join("\n"),
  );
  const [folder, setFolder] = useState(() =>
    active === null ? "" : folderOf(active.config)
  );
  const [advanced, setAdvanced] = useState(() => folder !== "");
  const [tried, setTried] = useState(false);
  // Using an earlier version asks first: what changes, and what does not.
  const [confirming, setConfirming] = useState<
    RepositoryProfileResponse | null
  >(null);

  const branches = parseBranches(branchText);
  const problem = settingsProblem(branches, folder);
  const next = nextRevision(profiles, repository.nextProfileRevision);
  const archived = repository.archivedAt !== null;
  // A repository with rules of its own is changed the same way as any other
  // (design-ux, #65): the branches are saved and the rules stay exactly as they
  // are, which the server does (`keepRepositoryRules`). The rules pin the
  // working folder, so it is shown as text with where to change it. A fixed
  // policy locks the branches: they are text too, and there is nothing to save.
  const rulesBind = active !== null && rulesInForce(active.config);
  const branchesFixed = active !== null && fixesBranches(active.config);
  const disabled = !canManage || offline || archived || settings.pending;
  // Where the person is sent. Inside a sentence the words themselves are the
  // link (design-ux, #475 review): no line after it repeating the same words.
  // Someone who may not open the page still reads the words, just not as a link.
  const organizationRulesWords = translate(
    "projects.repository.settings.organizationRules" as never,
  );
  const organizationRulesLink: ReactNode = canManage
    ? (
      <RouterLink
        variant="sentence"
        to="/settings/organization/repository-rules"
      >
        {organizationRulesWords}
      </RouterLink>
    )
    : organizationRulesWords;
  const rulesLink: ReactNode = canManage
    ? (
      <RouterLink
        variant="sentence"
        to="/projects/repositories/$repositoryId/rules"
        params={{ repositoryId: repository.id }}
      >
        {translate("projects.repository.settings.changeRules" as never)}
      </RouterLink>
    )
    : translate("projects.repository.settings.changeRules" as never);
  const madeForOtherBranch = (profile: RepositoryProfileResponse) => {
    const base = baseBranchOf(profile.config);
    return base !== null && base !== repository.defaultBranch ? base : null;
  };
  const failureText = (kind: string, version: number) =>
    withLink(
      translate(
        `projects.repository.failure.${kind}` as never,
        {
          version,
          organizationRules: LINK_SLOT,
          branch: baseBranchOf(
            profiles.find((profile) => profile.revision === version)?.config,
          ) ?? "",
          current: repository.defaultBranch,
        },
      ),
      organizationRulesLink,
    );
  const fixedBranchesNotice = withLink(
    translate(
      "projects.repository.settings.branchesFixed" as never,
      { organizationRules: LINK_SLOT },
    ),
    organizationRulesLink,
  );
  // #65: a version whose branches differ from the set the version in use fixes
  // cannot be activated; the server refuses it with repository_branches_locked.
  // One shared rule, compared through the same canonical JSON the server uses,
  // so the row and the refusal cannot disagree.
  const activationWouldRefuse = (profile: RepositoryProfileResponse) =>
    usesOtherBranches(active?.config ?? null, profile.config);
  const folderText = active === null ? "" : folderOf(active.config);
  // A folder is a path and reads in the code face; "The whole repository" is a
  // sentence about the folder, so it reads in the body face (design-ux, #475).
  const folderValue: ReactNode = folderText === ""
    ? translate("projects.repository.settings.folderWhole" as never)
    : (
      <span className="font-mono text-sm break-all" data-slot="data-text">
        {folderText}
      </span>
    );
  // Putting a version in use that does not carry the rules in force switches
  // them off: said in the confirmation, whose button is then the danger kind.
  const rulesStopWith = (candidate: RepositoryProfileResponse) =>
    !rulesBind || active === null ||
      (rulesInForce(candidate.config) &&
        sameRules(active.config, candidate.config))
      ? null
      : rulesInForce(candidate.config)
      ? "projects.repository.use.otherRules"
      : "projects.repository.use.rulesStop";
  const stopKey = confirming === null ? null : rulesStopWith(confirming);
  const earlier = newestFirst(profiles);
  const date = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );

  const branchError = !tried
    ? undefined
    : problem === "branches"
    ? translate("projects.repository.settings.branchesEmpty" as never)
    : problem === "tooMany"
    ? translate("projects.repository.settings.branchesTooMany" as never)
    : problem === "tooLong"
    ? translate("projects.repository.settings.branchesTooLong" as never)
    : problem === "characters"
    ? translate("projects.repository.settings.branchesControl" as never)
    : undefined;
  const folderError = tried && problem === "folder"
    ? translate("projects.repository.settings.folderInvalid" as never)
    : undefined;

  const submit = async () => {
    setTried(true);
    if (problem !== null || disabled) return;
    const saved = await settings.save({
      previous: active,
      revision: next,
      branches,
      folder,
    });
    if (saved) onClose();
  };

  const branchesHint = translate(
    "projects.repository.settings.branchesHelp" as never,
  );
  const folderHint = translate(
    "projects.repository.settings.folderHelp" as never,
  );

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => !open && !settings.pending && onClose()}
      >
        <DialogContent
          aria-busy={settings.pending || undefined}
          aria-describedby={undefined}
          className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
        >
          <DialogHeader>
            <DialogTitle>
              {translate("projects.repository.settings.title" as never)}
            </DialogTitle>
          </DialogHeader>
          <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
            <p className="text-sm text-muted-foreground">
              {translate("projects.repository.settings.intro" as never)}
            </p>
            {!canManage
              ? (
                <ArtifactNotice tone="information">
                  {translate("projects.repository.adminOnly" as never)}
                </ArtifactNotice>
              )
              : null}
            {archived
              ? (
                <ArtifactNotice tone="information">
                  {translate("projects.repository.archivedNotice" as never)}
                </ArtifactNotice>
              )
              : null}
            {settings.failure === null ? null : (
              <ArtifactNotice
                tone={settings.failure.kind === "conflict"
                  ? "warning"
                  : "error"}
              >
                <span
                  role={settings.failure.kind === "conflict"
                    ? "alert"
                    : undefined}
                >
                  {failureText(
                    settings.failure.kind,
                    settings.failure.version ?? 0,
                  )}
                </span>
              </ArtifactNotice>
            )}
            {branchesFixed
              ? (
                <>
                  <div data-testid="branches-fixed">
                    <ArtifactNotice tone="information">
                      {fixedBranchesNotice}
                    </ArtifactNotice>
                  </div>
                  <div className="flex flex-col gap-2">
                    <p className="text-sm font-medium">
                      {translate(
                        "projects.repository.settings.worksFrom" as never,
                      )}
                    </p>
                    <div
                      className="flex flex-col gap-1"
                      role="list"
                      data-testid="branches-text"
                    >
                      {branchesOf(active?.config).map((branch) => (
                        <div key={branch} role="listitem">
                          <span className="font-mono text-sm break-all">
                            {branch}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )
              : (
                <FormField
                  label={translate(
                    "projects.repository.settings.branches" as never,
                  )}
                  htmlFor={`${id}-branches`}
                  required
                  hint={branchesHint}
                  error={branchError}
                >
                  <Textarea
                    id={`${id}-branches`}
                    name="branches"
                    className="font-mono"
                    rows={4}
                    cols={40}
                    spellCheck={false}
                    autoComplete="off"
                    aria-describedby={fieldDescription(
                      `${id}-branches`,
                      branchError,
                      branchesHint,
                    )}
                    aria-invalid={branchError === undefined ? undefined : true}
                    aria-required="true"
                    disabled={disabled}
                    value={branchText}
                    onChange={(event) => setBranchText(event.target.value)}
                  />
                </FormField>
              )}
            {rulesBind || branchesFixed
              ? (
                <div className="flex flex-col gap-2" data-testid="folder-text">
                  <p className="text-sm font-medium">
                    {translate("projects.repository.settings.folder" as never)}
                  </p>
                  {folderValue}
                  {rulesBind
                    ? (
                      <p className="text-sm text-muted-foreground">
                        {withLink(
                          translate(
                            "projects.repository.settings.folderSetByRules" as never,
                            { rulesLink: LINK_SLOT },
                          ),
                          rulesLink,
                        )}
                      </p>
                    )
                    : null}
                </div>
              )
              : (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="self-start"
                    aria-expanded={advanced}
                    aria-controls={`${id}-advanced`}
                    onClick={() => setAdvanced(!advanced)}
                  >
                    {translate(
                      "projects.repository.settings.advanced" as never,
                    )}
                  </Button>
                  <div id={`${id}-advanced`} hidden={!advanced}>
                    <FormField
                      label={translate(
                        "projects.repository.settings.folder" as never,
                      )}
                      htmlFor={`${id}-folder`}
                      hint={folderHint}
                      error={folderError}
                    >
                      <Input
                        type="text"
                        id={`${id}-folder`}
                        name="folder"
                        className="font-mono"
                        aria-describedby={fieldDescription(
                          `${id}-folder`,
                          folderError,
                          folderHint,
                        )}
                        aria-invalid={folderError !== undefined || undefined}
                        autoComplete="off"
                        disabled={disabled}
                        value={folder}
                        onChange={(event) =>
                          setFolder(event.currentTarget.value)}
                      />
                    </FormField>
                  </div>
                </>
              )}
            {branchesFixed
              ? null
              : (
                <p className="text-sm text-muted-foreground">
                  {active === null
                    ? translate(
                      "projects.repository.settings.savesFirst" as never,
                      {
                        next,
                      },
                    )
                    : translate(
                      (isCheckMade(active.config)
                        ? "projects.repository.settings.savesAfterCheck"
                        : "projects.repository.settings.saves") as never,
                      { next, current: active.revision },
                    )}
                </p>
              )}
            {earlier.length === 0 ? null : (
              <>
                <h3 className="text-sm font-medium">
                  {translate("projects.repository.versions.title" as never)}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {translate("projects.repository.versions.note" as never)}
                </p>
                <div className="flex flex-col gap-2">
                  {earlier.map((profile) => (
                    <StackedRow
                      flush
                      key={profile.id}
                      data-testid={`profile-version-${profile.revision}`}
                      title={translate(
                        "projects.repository.earlier.row" as never,
                        {
                          version: profile.revision,
                          date: date(profile.createdAt),
                        },
                      )}
                      status={profile.id === active?.id
                        ? (
                          <Badge
                            variant="secondary"
                            className="bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                          >
                            {translate(
                              "projects.repository.earlier.inUse" as never,
                            )}
                          </Badge>
                        )
                        : madeForOtherBranch(profile) !== null
                        ? undefined
                        : activationWouldRefuse(profile)
                        ? (
                          <p className="text-sm text-muted-foreground">
                            {translate(
                              "projects.repository.earlier.otherBranches" as never,
                            )}
                          </p>
                        )
                        : (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={disabled}
                            onClick={() => setConfirming(profile)}
                          >
                            {translate(
                              "projects.repository.earlier.use" as never,
                              { version: profile.revision },
                            )}
                          </Button>
                        )}
                    >
                      {madeForOtherBranch(profile) === null ? null : (
                        <p
                          className="text-sm text-muted-foreground"
                          data-testid={`profile-version-${profile.revision}-branch`}
                        >
                          {translate(
                            "projects.repository.earlier.madeFor" as never,
                            {
                              branch: madeForOtherBranch(profile),
                              current: repository.defaultBranch,
                            },
                          )}
                        </p>
                      )}
                    </StackedRow>
                  ))}
                </div>
              </>
            )}
          </div>
          {branchesFixed ? null : (
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={settings.pending}
                onClick={onClose}
              >
                {translate("projects.repository.settings.cancel")}
              </Button>
              <Button
                type="button"
                disabled={disabled}
                aria-busy={settings.pending || undefined}
                onClick={() => void submit()}
              >
                {settings.pending
                  ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                  : null}
                {settings.pending
                  ? translate("projects.repository.settings.saving")
                  : translate("projects.repository.settings.save")}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
      {confirming === null ? null : (
        <ArtifactAlertDialog
          open
          onOpenChange={(next) =>
            !next && !settings.pending && setConfirming(null)}
          busy={settings.pending}
          title={translate("projects.repository.use.title" as never, {
            version: confirming.revision,
          })}
          cancelAction={
            <Button
              type="button"
              variant="outline"
              disabled={settings.pending}
              onClick={() => setConfirming(null)}
            >
              {translate("projects.repository.settings.cancel" as never)}
            </Button>
          }
          confirmAction={
            <Button
              type="button"
              variant={stopKey === null ? "default" : "destructive"}
              disabled={disabled}
              aria-busy={settings.pending || undefined}
              onClick={() =>
                void settings.use(confirming).then((used) => {
                  if (used) setConfirming(null);
                })}
            >
              {settings.pending
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {translate("projects.repository.earlier.use" as never, {
                version: confirming.revision,
              })}
            </Button>
          }
        >
          <p>
            {active === null
              ? translate("projects.repository.use.bodyFirst" as never, {
                version: confirming.revision,
              })
              : translate("projects.repository.use.body" as never, {
                version: confirming.revision,
                current: active.revision,
              })}
            {isCheckMade(active?.config) && !isCheckMade(confirming.config)
              ? ` ${translate("projects.repository.use.afterCheck" as never)}`
              : ""}
          </p>
          {stopKey === null
            ? null
            : (
              <p className="font-medium" data-testid="use-rules-stop">
                {translate(stopKey as never, {
                  version: confirming.revision,
                })}
              </p>
            )}
          {settings.failure === null ? null : (
            <ArtifactNotice
              tone={settings.failure.kind === "conflict" ? "warning" : "error"}
            >
              <span
                role={settings.failure.kind === "conflict"
                  ? "alert"
                  : undefined}
              >
                {failureText(
                  settings.failure.kind,
                  settings.failure.version ?? 0,
                )}
              </span>
            </ArtifactNotice>
          )}
        </ArtifactAlertDialog>
      )}
    </>
  );
}

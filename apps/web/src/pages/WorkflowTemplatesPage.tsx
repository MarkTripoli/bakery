import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  CircleCheckIcon,
  type LucideIcon,
  SplitIcon,
  SquareIcon,
  UserRoundIcon,
} from "lucide-react";
import {
  TEAM_TEMPLATE_TEAMS,
  TEAM_WORKFLOW_TEMPLATES,
  type TeamWorkflowTemplate,
} from "@bakery/contracts/team-workflow-templates";
import type { WorkflowVersionCreate } from "../api/client.ts";
import { SettingsContent } from "@/components/ui/page-header";
import { LibraryHero } from "@/components/skills/library-hero";
import { SkillCrumbs } from "@/components/skills/skill-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { SearchField, Segmented } from "@/components/ui/list-controls";
import { useBakeryApi } from "../api/context.tsx";
import { effectiveAccessQueryOptions } from "../api/query.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { InlineRouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { MakeCopyDialog } from "./library/MakeCopyDialog.tsx";
import {
  matchingTemplates,
  type TemplateGlyph,
  templateAsksAPerson,
  templateGlyphs,
  templateStepCount,
  type TemplateTeamFilter,
} from "./library/team-templates.ts";

const GLYPH_ICONS: Readonly<Record<TemplateGlyph, LucideIcon>> = {
  agent: BotIcon,
  ask: UserRoundIcon,
  approval: CircleCheckIcon,
  if: SplitIcon,
  step: SquareIcon,
};

function StepChain(
  { glyphs }: { readonly glyphs: readonly TemplateGlyph[] },
) {
  return (
    <span aria-hidden="true" className="flex items-center gap-1.5 text-subtle">
      {glyphs.map((glyph, index) => {
        const Icon = GLYPH_ICONS[glyph];
        return (
          <span className="flex items-center gap-1.5" key={index}>
            {index > 0 ? <span className="h-px w-3 bg-border" /> : null}
            <span className="grid size-7 place-items-center rounded-md bg-muted ring-1 ring-border ring-inset">
              <Icon className="size-3.5" />
            </span>
          </span>
        );
      })}
    </span>
  );
}

export function WorkflowTemplatesPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const offline = useConnectivity() === "offline";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const accessKnown = access.data !== undefined;
  const canManage = access.data?.role === "admin";
  const [team, setTeam] = useState<TemplateTeamFilter>("all");
  const [query, setQuery] = useState("");
  const [using, setUsing] = useState<TeamWorkflowTemplate | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const titleOf = (template: TeamWorkflowTemplate): string =>
    translate(`library.templates.item.${template.id}.title` as never);
  const lineOf = (template: TeamWorkflowTemplate): string =>
    translate(`library.templates.item.${template.id}.line` as never);
  const teamName = (value: TemplateTeamFilter): string =>
    translate(`library.templates.team.${value}` as never);

  const shown = matchingTemplates(
    TEAM_WORKFLOW_TEMPLATES,
    team,
    query,
    (template) =>
      [titleOf(template), lineOf(template), teamName(template.team)].join(" "),
  );

  return (
    <>
      <ShellSlot name="breadcrumbs">
        <SkillCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            { href: "/library", label: translate("library.title" as never) },
            { label: translate("library.templates.breadcrumb" as never) },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="workflow-templates-page" variant="wide">
        <LibraryHero
          title={translate("library.templates.title" as never)}
          lead={translate("library.templates.lead" as never)}
        />
        <div className="flex flex-col gap-4">
          {!accessKnown || canManage
            ? null
            : (
              <ArtifactNotice tone="information">
                {translate("library.templates.memberNotice" as never)}
              </ArtifactNotice>
            )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="max-w-full overflow-x-auto">
              <Segmented
                label={translate("library.templates.filter" as never)}
                onValueChange={setTeam}
                options={(["all", ...TEAM_TEMPLATE_TEAMS] as const).map((
                  value,
                ) => ({ value, label: teamName(value) }))}
                value={team}
              />
            </div>
            <SearchField
              className="w-60 max-md:w-full"
              label={translate("library.templates.search" as never)}
              onValueChange={setQuery}
              placeholder={translate("library.templates.search" as never)}
              value={query}
            />
          </div>
          <p className="text-sm text-subtle" role="status">
            {translate("library.templates.count" as never, {
              count: shown.length,
            })}
          </p>
          {shown.length === 0
            ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {translate("library.templates.none.title" as never)}
                  </EmptyTitle>
                  <EmptyDescription>
                    {translate("library.templates.none.description" as never)}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setTeam("all");
                      setQuery("");
                    }}
                  >
                    {translate("library.templates.none.clear" as never)}
                  </Button>
                </EmptyContent>
              </Empty>
            )
            : (
              <ul
                className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
                data-testid="workflow-templates"
              >
                {shown.map((template) => {
                  const title = titleOf(template);
                  return (
                    <li className="flex" key={template.id}>
                      <Card
                        className="w-full"
                        data-testid={`template-${template.id}`}
                        size="sm"
                      >
                        <CardHeader>
                          <div className="flex items-center gap-2">
                            <StepChain glyphs={templateGlyphs(template)} />
                            <Badge className="ml-auto" variant="secondary">
                              {teamName(template.team)}
                            </Badge>
                          </div>
                          <CardTitle className="mt-3">{title}</CardTitle>
                          <CardDescription>{lineOf(template)}</CardDescription>
                        </CardHeader>
                        <CardContent className="mt-auto">
                          <span className="text-xs text-subtle">
                            {translate("library.templates.steps" as never, {
                              count: templateStepCount(template),
                            })}
                            {templateAsksAPerson(template)
                              ? ` · ${
                                translate(
                                  "library.templates.asksPerson" as never,
                                )
                              }`
                              : null}
                          </span>
                        </CardContent>
                        {accessKnown
                          ? (
                            <CardFooter>
                              <Button
                                aria-label={translate(
                                  "library.templates.useLabel" as never,
                                  { name: title },
                                )}
                                disabled={!canManage || offline}
                                onClick={() => {
                                  opener.current =
                                    document.activeElement instanceof
                                        HTMLElement
                                      ? document.activeElement
                                      : null;
                                  setUsing(template);
                                }}
                                size="sm"
                                variant="outline"
                              >
                                {translate("library.templates.use" as never)}
                              </Button>
                            </CardFooter>
                          )
                          : null}
                      </Card>
                    </li>
                  );
                })}
              </ul>
            )}
          <p className="flex flex-wrap gap-x-1 text-sm text-subtle">
            <span>{translate("library.templates.missing" as never)}</span>
            <InlineRouterLink to="/library">
              {translate("library.templates.missingLink" as never)}
            </InlineRouterLink>
          </p>
        </div>
      </SettingsContent>
      {using === null ? null : (
        <MakeCopyDialog
          use="template"
          source={{
            name: titleOf(using),
            description: lineOf(using),
            definition: using.definition as WorkflowVersionCreate["definition"],
          }}
          onClose={() => {
            setUsing(null);
            focusAfterPaint(() => opener.current);
          }}
          onMade={(workflow) =>
            void navigate({
              to: "/library/workflows/$workflowId/edit",
              params: { workflowId: workflow.id },
            })}
        />
      )}
    </>
  );
}

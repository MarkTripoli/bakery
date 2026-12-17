import { readdir, readFile, stat } from "node:fs/promises";

export type CssPolicy = "shared" | "consumer" | "tailwind";

export type CssDefect = {
  path: string;
  line: number;
  column: number;
  message: string;
};

export type DiscoveredStylesheet = { path: string; policy: CssPolicy };

const localVariables = new Set([
  "--gutter",
  "--target-min",
  "--toast-stack-size",
  "--ui-scroll-pad-block-end",
  "--ui-scroll-pad-inline",
  "--xy-attribution-background-color",
  "--xy-background-color",
  "--xy-controls-box-shadow",
  "--xy-controls-button-background-color",
  "--xy-controls-button-background-color-hover",
  "--xy-controls-button-border-color",
  "--xy-controls-button-color",
  "--xy-edge-stroke",
  "--xy-edge-stroke-width",
]);
const structuralLines = [
  /^block-size: 1px$/,
  /^inline-size: 1px$/,
  /^margin: -1px$/,
  /^min-block-size: 100dvh$/,
  /^max-block-size: 28rem$/,
  /^max-block-size: calc\(100dvb - var\(--space-8\)\)$/,
  /^max-block-size: calc\(100dvb - var\(--space-5\)\)$/,
  /^max-block-size: calc\(\s*100dvb\s+-\s+var\(--crumb-h\)\s+-\s+var\(--gutter\)\s+-\s+var\(--space-5\)\s+-\s+var\(--border-default\)\s*\)$/,
  /^block-size: 100dvb$/,
  // Conversation column: the viewport below the 64px shell header.
  /^block-size: calc\(100dvb - var\(--layout-header\)\)$/,
  /^max-inline-size: 24rem$/,
  /^max-inline-size: 65ch$/,
  /^max-inline-size: 32ch$/,
  // HelpTip's phone panel: at most half the screen, longer text scrolls inside it.
  /^max-block-size: 50dvb$/,
  /^max-inline-size: min\(360px, calc\(100vw - var\(--space-8\)\)\)$/,
  /^max-inline-size: min\(var\(--layout-dialog\), calc\(100dvi - var\(--space-8\)\)\)$/,
  /^inline-size: min\(calc\(var\(--layout-dialog\) - var\(--space-10\)\), calc\(100dvi -\s+var\(--space-8\)\)\)$/,
  // HelpTip's tooltip: the inspector width, bounded by the logical viewport.
  /^max-inline-size: min\(var\(--layout-inspector\), calc\(100dvi - var\(--space-8\)\)\)$/,
  /^inline-size: min\(100%, 32ch\)$/,
  /^inline-size: min\(var\(--layout-content\), 100dvi\)$/,
  /^block-size: 20px$/,
  /^inline-size: 120px$/,
  /^block-size: 160px$/,
  /^grid-template-columns: minmax\(10rem, 2fr\) minmax\(6rem, 1fr\) minmax\(8rem, 1fr\)\s+auto$/,
  /^grid-template-columns: minmax\(10rem, 2fr\) minmax\(9rem, 1fr\) minmax\(8rem, 2fr\)\s+10rem$/,
  /^grid-template-columns: minmax\(0, 1fr\) minmax\(12rem, 20rem\)$/,
  /^grid-template-columns: minmax\(7rem, 0.35fr\) minmax\(0, 1fr\)$/,
  // Paper V-0 authentication artboards (docs/technical-design/auth-mocks/auth.css).
  /^gap: 28px$/, // auth.css:9 .form-content; also .brand-content tablet (auth.css:12)
  /^max-inline-size: 420px$/, // auth.css:13 .form-content, .form-bottom phone
  /^block-size: 28px$/, // auth.css:10 .small-brand img
  /^inline-size: 28px$/, // auth.css:10 .small-brand img
  /^block-size: 52px$/, // auth.css:21 .otp-input
  /^max-inline-size: 280px$/, // auth.css:21 .otp-input
  /^block-size: 36px$/, // auth.css:8 .avatar
  /^inline-size: 36px$/, // auth.css:8 .item>.avatar, .item>.icon
  /^max-inline-size: 760px$/, // auth.css:10 .settings-content max-width:840px less its 40px padding (the app shell's <main> gutter)
  /^gap: 3px$/, // auth.css:8 .item h3 margin:0 0 3px
  /^block-size: 176px$/, // auth.css:22 .totp-qr
  /^inline-size: 176px$/, // auth.css:22 .totp-qr
  /^min-inline-size: 190px$/, // auth.css:22 .qr-setup>.stack
  // Installation settings template: 45rem form measure, 12.5rem label column, 18px radio glyph.
  /^grid-template-columns: 12.5rem minmax\(0, 1fr\)$/,
  /^inline-size: 1.125rem$/,
  /^block-size: 1.125rem$/,
];

const allowedMediaQueries = new Set([
  "@media (min-width: 744px)",
  "@media (min-width: 1280px)",
  "@media (min-width: 1500px)",
  "@media (max-width: 1279px)",
  "@media (max-width: 743px)",
  "@media (max-width: 640px)",
  "@media (max-width: 420px)", // auth.css:24 small-phone band
  "@media (max-width: 360px)",
  "@media (max-width: 20rem)", // feedback.css: a dismissible notice on a phone at 200% zoom (about 195px); 360px would also change common 360px phones
  "@media (max-height: 540px)",
  "@media (pointer: fine)",
  "@media (pointer: coarse)",
  "@media (prefers-reduced-motion: reduce)",
  // Tablet band for the Paper auth-mocks brand pane (auth.css:12).
  "@media (min-width: 744px) and (max-width: 1100px)",
]);

const visualProperties = new Set([
  "border",
  "border-block-end",
  "border-block-start",
  "border-inline-end",
  "border-inline-start",
  "border-radius",
  "box-shadow",
  "z-index",
  "outline",
  "outline-offset",
  "stroke-width",
  "animation-duration",
  "transition-duration",
]);

const colorProperties = new Set([
  "accent-color",
  "background",
  "background-color",
  "border-block-end-color",
  "border-block-start-color",
  "border-color",
  "border-inline-end-color",
  "border-inline-start-color",
  "color",
  "fill",
  "outline-color",
  "stroke",
  "text-decoration-color",
]);

const allowedColorKeywords = new Set([
  "currentcolor",
  "inherit",
  "initial",
  "none",
  "revert",
  "revert-layer",
  "transparent",
  "unset",
]);

const generatedUiExclusions = new Set([
  "src/foundations/tokens.css",
  "src/foundations/theme.css",
  "src/foundations/index.css",
]);

const evidenceSurfacePattern = /(?:^|\/)(?:\.storybook|storybook-static)\//;

function locate(
  source: string,
  index: number,
): { line: number; column: number } {
  const line = source.slice(0, index).split("\n").length;
  const lineStart = source.lastIndexOf("\n", index - 1) + 1;
  return { line, column: index - lineStart + 1 };
}

export const tailwindStylesheet = "apps/web/src/styles/tailwind.css";

const tailwindImports = new Map<string, string | null>([
  ["tailwindcss/theme.css", "theme(inline)"],
  ["tailwindcss/utilities.css", "source(none)"],
  ["tw-animate-css", null],
]);

const tailwindSourceDirectories = [
  "apps/web/src/components/",
  "apps/web/src/pages/task-conversation/",
  "apps/web/src/pages/task-tools/",
  "apps/web/src/pages/task-targets/",
  "apps/web/src/pages/task-run-dock/",
  "apps/web/src/pages/task-run-steps/",
  "apps/web/src/pages/task-run-retry/",
  "apps/web/src/pages/task-run-wait/",
  "apps/web/src/pages/task-delivery/",
  "apps/web/src/pages/people/",
  "apps/web/src/pages/service-accounts/",
  "apps/web/src/pages/files/",
  "apps/web/src/pages/file-viewer/",
  "apps/web/src/pages/issues/",
  "apps/web/src/pages/batches/",
  "apps/web/src/pages/integrations/",
  "apps/web/src/pages/plugins/",
  "apps/web/src/pages/shared/",
];

export function isTailwindSource(path: string): boolean {
  return tailwindSourceFiles.has(path) ||
    tailwindSourceDirectories.some((directory) => path.startsWith(directory));
}

const tailwindSourceFiles = new Set([
  "apps/web/src/pages/library/DraftHistoryPanel.tsx",
  "apps/web/src/pages/library/EditorPanel.tsx",
  "apps/web/src/pages/library/StartPanel.tsx",
  "apps/web/src/pages/library/StepPanel.tsx",
  "apps/web/src/pages/library/SuggestedEdits.tsx",
  "apps/web/src/pages/library/WorkflowDiagram.tsx",
  "apps/web/src/pages/library/WorkflowEditorPage.tsx",
  "apps/web/src/pages/library/diagram-view.tsx",
  "apps/web/src/pages/library/WorkflowCanvas.tsx",
  "apps/web/src/screens/SessionsSettingsScreen.tsx",
  "apps/web/src/fixtures/ApiBoundaryFixture.tsx",
  "apps/web/src/fixtures/CacheScopeFixture.tsx",
  "apps/web/src/fixtures/OrganizationFixture.tsx",
  "apps/web/src/fixtures/ShellStateFixture.tsx",
  "apps/web/src/screens/RevokeSessionsScreen.tsx",
  "apps/web/src/screens/RevokeClientScreen.tsx",
  "apps/web/src/pages/projects/AddRepositoryDialog.tsx",
  "apps/web/src/pages/projects/ApplicationDialog.tsx",
  "apps/web/src/pages/projects/CheckHostRow.tsx",
  "apps/web/src/pages/projects/CheckHostsCard.tsx",
  "apps/web/src/pages/projects/CheckHostsSheet.tsx",
  "apps/web/src/pages/projects/EditRepositoryDialog.tsx",
  "apps/web/src/pages/projects/NamesCard.tsx",
  "apps/web/src/pages/projects/NamesSheet.tsx",
  "apps/web/src/pages/projects/PreviewCommandCard.tsx",
  "apps/web/src/pages/projects/PreviewCommandForm.tsx",
  "apps/web/src/pages/projects/ProjectRows.tsx",
  "apps/web/src/pages/projects/ReadinessStep.tsx",
  "apps/web/src/pages/projects/RepositoryFrame.tsx",
  "apps/web/src/pages/projects/SupportDetails.tsx",
  "apps/web/src/pages/projects/TestNameDialog.tsx",
  "apps/web/src/pages/projects/WorkingSettingsSheet.tsx",
  "apps/web/src/pages/ChooseRepositoriesSheet.tsx",
  "apps/web/src/pages/OrganizationRepositoryRuleEditorPage.tsx",
  "apps/web/src/pages/OrganizationRepositoryRulesPage.tsx",
  "apps/web/src/pages/ProjectsPage.tsx",
  "apps/web/src/pages/RepositoryPage.tsx",
  "apps/web/src/pages/RepositoryRulesPage.tsx",
  "apps/web/src/pages/repository-rules/AddRuleDialog.tsx",
  "apps/web/src/pages/repository-rules/HistoryPanel.tsx",
  "apps/web/src/pages/repository-rules/ReviewPublishDialog.tsx",
  "apps/web/src/pages/repository-rules/RulesPanel.tsx",
  "apps/web/src/pages/repository-rules/leave-guard.tsx",
  "apps/web/src/fixtures/ComponentGallery.tsx",
  "apps/web/src/pages/task-requests/RequestsForYou.tsx",
  "apps/web/src/pages/task-waiting/AgentWaiting.tsx",
  "apps/web/src/pages/TaskRunSection.tsx",
  "apps/web/src/pages/TaskRunOutput.tsx",
  "apps/web/src/pages/TaskRunOutputStream.tsx",
  "apps/web/src/pages/TaskRunRevision.tsx",
  "apps/web/src/pages/TaskRunStepReview.tsx",
  "apps/web/src/pages/TaskRunControls.tsx",
  "apps/web/src/pages/TaskStartRun.tsx",
  "apps/web/src/pages/TaskRunArtifactCard.tsx",
  "apps/web/src/pages/task-attachments/AttachedFiles.tsx",
  "apps/web/src/pages/task-handover/HandOver.tsx",
  "apps/web/src/pages/AccountMenu.tsx",
  "apps/web/src/pages/AuditEventsPage.tsx",
  "apps/web/src/pages/AuditExportDialog.tsx",
  "apps/web/src/pages/AuditRetentionControl.tsx",
  "apps/web/src/pages/CustomRolesPanel.tsx",
  "apps/web/src/pages/SignInRows.tsx",
  "apps/web/src/pages/SsoPage.tsx",
  "apps/web/src/pages/SsoRemoveDialog.tsx",
  "apps/web/src/pages/AddSkillPage.tsx",
  "apps/web/src/pages/SkillPage.tsx",
  "apps/web/src/pages/SkillEditorPage.tsx",
  "apps/web/src/pages/SkillUpdatePage.tsx",
  "apps/web/src/pages/ArtifactRetrievalPage.tsx",
  "apps/web/src/pages/ArtifactRetrievalView.tsx",
  "apps/web/src/pages/ArtifactEditor.tsx",
  "apps/web/src/pages/ArtifactPublish.tsx",
  "apps/web/src/pages/ArtifactStorageStatus.tsx",
  "apps/web/src/pages/ArtifactPinControl.tsx",
  "apps/web/src/pages/ArtifactPreviewHandoff.tsx",
  "apps/web/src/pages/ArtifactComments.tsx",
  "apps/web/src/pages/ArtifactCommentThread.tsx",
  "apps/web/src/pages/ArtifactCommentEditor.tsx",
  "apps/web/src/pages/ArtifactCommentAnchor.tsx",
  "apps/web/src/pages/ArtifactDiscussionView.tsx",
  "apps/web/src/pages/ArtifactSuggestions.tsx",
  "apps/web/src/pages/ArtifactRevisionDetailsView.tsx",
  "apps/web/src/pages/ArtifactContentPreview.tsx",
  "apps/web/src/pages/TaskArtifactPane.tsx",
  "apps/web/src/pages/RunArtifactsLink.tsx",
  "apps/web/src/pages/DeliveryReportMenu.tsx",
  "apps/web/src/pages/issues/DeliveryLine.tsx",
  "apps/web/src/fixtures/ArtifactFixture.tsx",
  "apps/web/src/screens/DeliveryScreen.tsx",
  "apps/web/src/screens/delivery/DeliveryChart.tsx",
  "apps/web/src/pages/EvaluationRunPage.tsx",
  "apps/web/src/pages/MachineAddPage.tsx",
  "apps/web/src/pages/MachineModels.tsx",
  "apps/web/src/pages/library/AgentSkillDialogs.tsx",
  "apps/web/src/pages/MachineChecks.tsx",
  "apps/web/src/pages/library/SkillWritePreview.tsx",
  "apps/web/src/pages/library/SkillsTab.tsx",
  "apps/web/src/pages/MachineRepair.tsx",
  "apps/web/src/pages/library/SkillFileView.tsx",
  "apps/web/src/fixtures/MachinesFixture.tsx",
  "apps/web/src/pages/AgentPage.tsx",
  "apps/web/src/pages/AutoUpdateConfirm.tsx",
  "apps/web/src/pages/CopyValueButton.tsx",
  "apps/web/src/pages/UnprovenSystemNotice.tsx",
  "apps/web/src/pages/FinishingSetup.tsx",
  "apps/web/src/pages/SettingsIndexPage.tsx",
  "apps/web/src/pages/InstallationSettingsPage.tsx",
  "apps/web/src/pages/OrganizationRolesPage.tsx",
  "apps/web/src/pages/library/MemoryFactSheet.tsx",
  "apps/web/src/pages/library/MemoryFactActions.tsx",
  "apps/web/src/pages/library/ApprovalPanel.tsx",
  "apps/web/src/pages/library/SeatEditor.tsx",
  "apps/web/src/screens/DefaultAgentsScreen.tsx",
  "apps/web/src/pages/library/SkillGrantRow.tsx",
  "apps/web/src/pages/library/NewWorkflowDialog.tsx",
  "apps/web/src/pages/library/RetireEntry.tsx",
  "apps/web/src/pages/MachineTabs.tsx",
  "apps/web/src/pages/library/LibraryListingNotice.tsx",
  "apps/web/src/pages/MachineDetailPage.tsx",
  "apps/web/src/screens/SkillStorageSection.tsx",
  "apps/web/src/pages/library/SeatMemorySection.tsx",
  "apps/web/src/pages/MachineAddParts.tsx",
  "apps/web/src/pages/library/SkillNewDialog.tsx",
  "apps/web/src/pages/MachineSoftwareChange.tsx",
  "apps/web/src/pages/MachineEveryone.tsx",
  "apps/web/src/pages/MachineList.tsx",
  "apps/web/src/pages/library/SkillActions.tsx",
  "apps/web/src/pages/LibraryPage.tsx",
  "apps/web/src/pages/MachineAgents.tsx",
  "apps/web/src/pages/library/VersionRows.tsx",
  "apps/web/src/pages/MachinesPage.tsx",
  "apps/web/src/pages/MachineCheckTable.tsx",
  "apps/web/src/pages/MachineCommand.tsx",
  "apps/web/src/pages/MachineSettingsFields.tsx",
  "apps/web/src/pages/machine-wording.tsx",
  "apps/web/src/pages/MachinePanel.tsx",
  "apps/web/src/pages/library/EvaluationStartDialog.tsx",
  "apps/web/src/pages/library/AgentSkills.tsx",
  "apps/web/src/pages/MachineWizardPage.tsx",
  "apps/web/src/pages/library/ImportDialog.tsx",
  "apps/web/src/pages/MachineWork.tsx",
  "apps/web/src/pages/DomainVerificationRecord.tsx",
  "apps/web/src/pages/FingerprintRow.tsx",
  "apps/web/src/pages/HealthPage.tsx",
  "apps/web/src/pages/SetupInstructions.tsx",
  "apps/web/src/pages/library/WorkflowDock.tsx",
  "apps/web/src/pages/library/SkillSourceCheckControl.tsx",
  "apps/web/src/pages/library/SkillUseVersion.tsx",
  "apps/web/src/pages/library/LibraryRows.tsx",
  "apps/web/src/pages/AgentRowMenu.tsx",
  "apps/web/src/pages/SeatMemoryLine.tsx",
  "apps/web/src/pages/WorkflowPage.tsx",
  "apps/web/src/pages/MachineLinkPage.tsx",
  "apps/web/src/pages/AgentSignInsPage.tsx",
  "apps/web/src/pages/BuiltInWorkflowPage.tsx",
  "apps/web/src/pages/library/SkillUsedByUpdate.tsx",
  "apps/web/src/pages/library/EvaluationsTab.tsx",
  "apps/web/src/pages/machine-arrival.tsx",
  "apps/web/src/pages/WorkflowChoice.tsx",
  "apps/web/src/pages/EvaluationComparePage.tsx",
  "apps/web/src/pages/CodingAgents.tsx",
  "apps/web/src/pages/MachineModelNewPage.tsx",
  "apps/web/src/pages/MachineAccounts.tsx",
  "apps/web/src/pages/EvaluationComparePicker.tsx",
  "apps/web/src/pages/ScimConnectionPage.tsx",
  "apps/web/src/pages/library/SkillFileDialogs.tsx",
  "apps/web/src/pages/library/SaveToLibraryDialog.tsx",
  "apps/web/src/pages/library/MakeCopyDialog.tsx",
  "apps/web/src/pages/library/DraftKeptNotice.tsx",
  "apps/web/src/pages/library/DraftHistoryPanel.tsx",
  "apps/web/src/pages/library/PublishSummary.tsx",
  "apps/web/src/pages/library/StartPanel.tsx",
  "apps/web/src/pages/library/StepPanel.tsx",
  "apps/web/src/pages/library/SuggestedEdits.tsx",
  "apps/web/src/pages/library/TaskPanel.tsx",
  "apps/web/src/pages/library/ViewingNotice.tsx",
  "apps/web/src/pages/library/WorkflowDiagram.tsx",
  "apps/web/src/pages/library/WorkflowEditorPage.tsx",
  "apps/web/src/pages/MachineLoading.tsx",
  "apps/web/src/pages/TasksPage.tsx",
  "apps/web/src/pages/NewTaskComposer.tsx",
  "apps/web/src/pages/task-session-view.tsx",
  "apps/web/src/pages/task-coordination/LaneRow.tsx",
  "apps/web/src/pages/task-coordination/PlanProvenance.tsx",
  "apps/web/src/pages/task-coordination/TaskCoordinationPage.tsx",
  "apps/web/src/pages/task-given/DocumentList.tsx",
  "apps/web/src/pages/task-given/GivenFolderRow.tsx",
  "apps/web/src/pages/task-given/GivenPanel.tsx",
  "apps/web/src/pages/task-media/MediaCutPlayer.tsx",
  "apps/web/src/pages/task-media/RunMediaPanel.tsx",
  "apps/web/src/pages/task-media/VideoSpend.tsx",
  "apps/web/src/pages/task-step-approval/SeatHandover.tsx",
  "apps/web/src/pages/task-step-approval/StepApprovalPane.tsx",
  "apps/web/src/pages/task-waiting/AgentWaiting.tsx",
  "apps/web/src/pages/task-waiting/Chooser.tsx",
  "apps/web/src/pages/task-waiting/RouteWaiting.tsx",
  "apps/web/src/pages/task-waiting/WaitingFor.tsx",
  "apps/web/src/pages/TaskRunArchive.tsx",
  "apps/web/src/pages/FilesPage.tsx",
  "apps/web/src/pages/FileVersionPage.tsx",
  "apps/web/src/pages/IssuePage.tsx",
  "apps/web/src/pages/IssueSettingsListPage.tsx",
  "apps/web/src/pages/IssueSettingsPage.tsx",
  "apps/web/src/pages/IssueWork.tsx",
  "apps/web/src/pages/IssueWorkBanner.tsx",
  "apps/web/src/pages/IssuesList.tsx",
  "apps/web/src/pages/IssuesPage.tsx",
  "apps/web/src/pages/IssuesTroubleBanner.tsx",
  "apps/web/src/pages/BatchPage.tsx",
  "apps/web/src/pages/BatchStartPage.tsx",
  "apps/web/src/pages/BatchesListPage.tsx",
  "apps/web/src/screens/InstallationIntegrationsScreen.tsx",
  "apps/web/src/pages/PluginAuthoringPage.tsx",
  "apps/web/src/pages/PluginFramePage.tsx",
  "apps/web/src/pages/PluginPage.tsx",
  "apps/web/src/pages/PluginsPage.tsx",
]);

const tailwindRootSelectors = new Set([
  ":root",
  "[data-theme]",
  '[data-theme="light"]',
  '[data-theme="dark"]',
]);

const tailwindDirectives =
  /@(?:import\s+["']tailwindcss|tailwind\b|theme\b|apply\b|source\b|utility\b|custom-variant\b|plugin\b|config\b)/g;

const shadcnReference = /^var\(--shadcn-[a-z0-9-]+\)$/;

type CssStatement = {
  prelude: string;
  start: number;
  body?: { start: number; end: number };
};

function blankComments(source: string): string {
  return source.replace(
    /\/\*[\s\S]*?\*\//g,
    (comment) => comment.replace(/[^\n]/g, " "),
  );
}

function matchingBrace(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    if (source[index] === "{") depth++;
    else if (source[index] === "}" && --depth === 0) return index;
  }
  return source.length;
}

function cssStatements(
  source: string,
  from = 0,
  to = source.length,
): CssStatement[] {
  const statements: CssStatement[] = [];
  let start = from;
  for (let index = from; index < to; index++) {
    const char = source[index];
    if (char !== ";" && char !== "{") continue;
    const raw = source.slice(start, index);
    const prelude = raw.trim().replace(/\s+/g, " ");
    const at = start + raw.length - raw.trimStart().length;
    if (char === ";") {
      if (prelude) statements.push({ prelude, start: at });
      start = index + 1;
      continue;
    }
    const end = matchingBrace(source, index);
    statements.push({ prelude, start: at, body: { start: index + 1, end } });
    index = end;
    start = end + 1;
  }
  const rest = source.slice(start, to);
  if (rest.trim()) {
    statements.push({
      prelude: rest.trim().replace(/\s+/g, " "),
      start: start + rest.length - rest.trimStart().length,
    });
  }
  return statements;
}

function splitSelectors(prelude: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < prelude.length; index++) {
    const char = prelude[index];
    if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === "," && depth === 0) {
      selectors.push(prelude.slice(start, index).trim());
      start = index + 1;
    }
  }
  selectors.push(prelude.slice(start).trim());
  return selectors.map((selector) => selector.replaceAll("'", '"'));
}

function declarationsOf(source: string, body: { start: number; end: number }) {
  return cssStatements(source, body.start, body.end).map((statement) => {
    const colon = statement.prelude.indexOf(":");
    return {
      ...statement,
      name: colon < 0 ? "" : statement.prelude.slice(0, colon).trim(),
      value: colon < 0 ? "" : statement.prelude.slice(colon + 1).trim(),
    };
  });
}

function resolveSource(stylesheet: string, target: string): string {
  const parts = stylesheet.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function validateTailwindCss(
  path: string,
  rawSource: string,
  generatedVariables: ReadonlySet<string>,
): CssDefect[] {
  const source = blankComments(rawSource);
  const defects: CssDefect[] = [];
  const add = (index: number, message: string) => {
    const { line, column } = locate(source, index);
    defects.push({ path, line, column, message });
  };
  for (
    const match of source.matchAll(/(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/gi)
  ) {
    add(match.index ?? 0, "raw color");
  }
  for (const match of source.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
    if (!match[1].startsWith("--shadcn-")) {
      add(
        match.index ?? 0,
        `Tailwind CSS reads only --shadcn- variables, not ${match[1]}`,
      );
    }
  }
  for (const statement of cssStatements(source)) {
    const { prelude, start, body } = statement;
    if (!body) {
      const imported = /^@import ["']([^"']+)["']\s*(.*)$/.exec(prelude);
      const sourced = /^@source ["']([^"']+)["']$/.exec(prelude);
      if (/^@layer [a-z-]+(?:, [a-z-]+)*$/.test(prelude)) continue;
      if (/^@custom-variant [a-z-]+ \(.+\)$/.test(prelude)) continue;
      if (imported) {
        const [, name, modifiers] = imported;
        if (!tailwindImports.has(name)) {
          add(
            start,
            name === "tailwindcss" || name.includes("preflight")
              ? `import ${name} brings the preflight reset, which restyles existing screens`
              : `import ${name} is not one of ${
                [...tailwindImports.keys()].join(", ")
              }`,
          );
          continue;
        }
        const required = tailwindImports.get(name);
        if (required && !modifiers.includes(required)) {
          add(start, `import ${name} needs ${required}`);
        }
        continue;
      }
      if (sourced) {
        const target = resolveSource(path, sourced[1]);
        const allowed = tailwindSourceFiles.has(target) ||
          tailwindSourceDirectories.some((directory) =>
            `${target}/`.startsWith(directory)
          );
        if (!allowed) {
          add(
            start,
            `@source ${sourced[1]} reaches outside the shadcn/ui code`,
          );
        }
        continue;
      }
      add(start, `unsupported statement ${prelude}`);
      continue;
    }
    if (/^@(?:custom-variant|utility) [a-z-]+$/.test(prelude)) continue;
    if (prelude.startsWith("@theme")) {
      if (prelude !== "@theme inline") {
        add(start, "use @theme inline so no theme variable lands on :root");
      }
      for (const declaration of declarationsOf(source, body)) {
        if (!/^--(?:color|radius|font)-[a-z0-9-]+$/.test(declaration.name)) {
          add(
            declaration.start,
            `theme key ${declaration.prelude} is not a --color-, --radius- or --font- key`,
          );
        } else if (
          !declaration.name.startsWith("--font-") &&
          !shadcnReference.test(declaration.value)
        ) {
          add(
            declaration.start,
            `theme key ${declaration.name} must map to a --shadcn- variable`,
          );
        }
      }
      continue;
    }
    if (prelude === "@layer base") {
      for (const rule of cssStatements(source, body.start, body.end)) {
        if (!rule.body || rule.prelude.startsWith("@")) {
          add(rule.start, `unsupported base statement ${rule.prelude}`);
          continue;
        }
        for (const selector of splitSelectors(rule.prelude)) {
          if (!selector.includes("[data-slot]")) {
            add(
              rule.start,
              `base rule ${selector} must be scoped to [data-slot] so it cannot reach existing screens`,
            );
          }
        }
      }
      continue;
    }
    if (prelude.startsWith("@")) {
      add(start, `unsupported block ${prelude}`);
      continue;
    }
    for (const selector of splitSelectors(prelude)) {
      if (!tailwindRootSelectors.has(selector)) {
        add(
          start,
          `rule ${selector} must sit in @layer base, scoped to [data-slot]`,
        );
      }
    }
    for (const declaration of declarationsOf(source, body)) {
      const { name, value } = declaration;
      if (generatedVariables.has(name)) {
        add(
          declaration.start,
          `Tailwind CSS may not redefine generated variable ${name}`,
        );
      } else if (name.startsWith("--aui-")) {
        if (!shadcnReference.test(value)) {
          add(
            declaration.start,
            `affectUI hook ${name} must map to a --shadcn- variable`,
          );
        }
      } else if (!name.startsWith("--shadcn-")) {
        add(
          declaration.start,
          `only --shadcn- and --aui- variables may be set here, not ${declaration.prelude}`,
        );
      }
    }
  }
  return defects.sort((a, b) =>
    a.line - b.line || a.column - b.column ||
    a.message.localeCompare(b.message)
  );
}

export function validateCss(
  path: string,
  source: string,
  generatedVariables: ReadonlySet<string>,
  policy: CssPolicy = "shared",
): CssDefect[] {
  if (policy === "tailwind") {
    return validateTailwindCss(path, source, generatedVariables);
  }
  const defects: CssDefect[] = [];
  const add = (index: number, message: string) => {
    const { line, column } = locate(source, index);
    defects.push({ path, line, column, message });
  };
  for (const match of source.matchAll(tailwindDirectives)) {
    add(
      match.index ?? 0,
      `Tailwind belongs in ${tailwindStylesheet}, not ${match[0]}`,
    );
  }
  for (
    const match of source.matchAll(
      /(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/gi,
    )
  ) {
    add(match.index ?? 0, "raw color");
  }
  for (
    const match of source.matchAll(
      /\b(font(?:-size|-weight)?|line-height|letter-spacing)\s*:\s*([^;{}]+)/g,
    )
  ) {
    const value = match[2].trim();
    if (!/^(?:inherit\b|var\()/.test(value)) {
      add(match.index ?? 0, `raw typography ${match[0].trim()}`);
    }
  }
  for (const match of source.matchAll(/\b([a-z-]+):\s*([^;{}]+)/g)) {
    const property = match[1];
    const value = match[2].trim().replace(/\s+/g, " ").replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")");
    const declaration = `${property}: ${value}`;
    if (
      colorProperties.has(property) &&
      !value.startsWith("var(") &&
      !allowedColorKeywords.has(value.toLowerCase())
    ) {
      add(match.index ?? 0, `raw color ${declaration}`);
    }
    if (visualProperties.has(property) && !value.startsWith("var(")) {
      add(match.index ?? 0, `raw visual value ${declaration}`);
    }
    if (
      /^(?:gap|padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|(?:min|max-)?(?:block|inline)-size|grid-template-columns)$/
        .test(property) &&
      /\b\d+(?:\.\d+)?(?:px|rem|ch|dvb|dvi|vw|vh)\b/.test(value) &&
      (policy !== "shared" ||
        !structuralLines.some((allowed) => allowed.test(declaration)))
    ) {
      add(match.index ?? 0, `raw structural value ${declaration}`);
    }
  }
  for (const match of source.matchAll(/@media\s+([^\{]+)\{/g)) {
    const query = `@media ${match[1].trim()}`;
    if (!allowedMediaQueries.has(query)) {
      add(match.index ?? 0, `raw media query ${query}`);
    }
  }
  for (const match of source.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
    const name = match[1];
    const allowed = generatedVariables.has(name) ||
      (policy === "shared" && localVariables.has(name));
    if (!allowed) {
      add(match.index ?? 0, `unknown variable ${name}`);
    }
  }
  for (
    const match of source.matchAll(
      /(?:^|[;{}])\s*(--[a-z0-9-]+)\s*:\s*([^;{}]+)/gm,
    )
  ) {
    const name = match[1];
    const value = match[2].trim();
    const generated = generatedVariables.has(name);
    const local = policy === "shared" && localVariables.has(name);
    if (generated && policy === "consumer") {
      add(
        (match.index ?? 0) + match[0].indexOf(name),
        `consumer CSS may not redefine generated variable ${name}`,
      );
    } else if (!generated && !local) {
      add(
        (match.index ?? 0) + match[0].indexOf(name),
        `unknown custom property ${name}`,
      );
    } else if (local && !value.startsWith("var(")) {
      add(
        (match.index ?? 0) + match[0].indexOf(name),
        `raw responsive value ${name}: ${value}`,
      );
    }
  }
  return defects.sort((a, b) =>
    a.line - b.line || a.column - b.column ||
    a.message.localeCompare(b.message)
  );
}

export const retiredSurfaceVariables = [
  "--bg-workspace",
  "--bg-panel",
  "--bg-card",
  "--bg-elevated",
  "--bg-subtle",
  "--bg-hover",
  "--bg-hover-strong",
  "--bg-selected",
  "--border-hairline",
  "--border-control",
  "--border-strong",
  "--border-input",
  "--color-canvas",
  "--color-surface",
  "--color-surface-subtle",
  "--color-surface-raised",
  "--color-border",
  "--color-border-strong",
  "--cmd-bg",
  "--cmd-border",
  "--cmd-selected",
  "--cmd-ink",
  "--cmd-muted",
  "--cmd-shortcut",
  "--cmd-key",
] as const;

export type RetiredSurfaceBaseline = Readonly<Record<string, number>>;

export function retiredSurfaceUses(source: string): number[] {
  const uses: number[] = [];
  const pattern = new RegExp(
    `var\\(\\s*(?:${retiredSurfaceVariables.join("|")})\\s*[,)]`,
    "g",
  );
  for (const match of source.matchAll(pattern)) uses.push(match.index ?? 0);
  return uses;
}

export function retiredSurfaceDefects(
  path: string,
  source: string,
  baseline: RetiredSurfaceBaseline,
): CssDefect[] {
  const uses = retiredSurfaceUses(source);
  const allowed = baseline[path] ?? 0;
  if (uses.length > allowed) {
    const { line, column } = locate(source, uses[allowed]);
    return [{
      path,
      line,
      column,
      message:
        `retired surface colour: ${uses.length} uses but the baseline allows ${allowed}; use the theme colours (--background, --card, --popover, --muted, --border, --input, --field-fill)`,
    }];
  }
  if (uses.length < allowed) {
    return [{
      path,
      line: 1,
      column: 1,
      message:
        `the retired-surface baseline lists ${allowed} uses but the file has ${uses.length}; lower the baseline`,
    }];
  }
  return [];
}

export function formatCssDefect(defect: CssDefect): string {
  return `${defect.path}:${defect.line}:${defect.column}: ${defect.message}`;
}

async function collectStylesheets(dir: string, files: string[]) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectStylesheets(full, files);
    } else if (entry.isFile() && entry.name.endsWith(".css")) {
      files.push(full);
    }
  }
}

export async function discoverStylesheets(
  root: string,
): Promise<DiscoveredStylesheet[]> {
  const manifest = JSON.parse(await readFile(`${root}/package.json`, "utf8"));
  const discovered: DiscoveredStylesheet[] = [];
  for (const pattern of manifest.workspaces ?? []) {
    const [base, leaf] = pattern.split("/");
    const baseDir = `${root}/${base}`;
    let baseStat;
    try {
      baseStat = await stat(baseDir);
    } catch {
      continue;
    }
    if (!baseStat.isDirectory()) continue;
    for (const entry of await readdir(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (leaf && leaf !== "*" && leaf !== entry.name) continue;
      const dir = `${baseDir}/${entry.name}`;
      let packageStat;
      try {
        packageStat = await stat(`${dir}/package.json`);
      } catch {
        continue;
      }
      if (!packageStat.isFile()) continue;
      const srcDir = `${dir}/src`;
      let srcStat;
      try {
        srcStat = await stat(srcDir);
      } catch {
        continue;
      }
      if (!srcStat.isDirectory()) continue;
      const name = JSON.parse(
        await readFile(`${dir}/package.json`, "utf8"),
      ).name as string | undefined;
      const shared = name === "@bakery/ui";
      const files: string[] = [];
      await collectStylesheets(srcDir, files);
      for (const file of files.sort()) {
        const packagePath = file.slice(dir.length + 1);
        if (shared && generatedUiExclusions.has(packagePath)) continue;
        const workspacePath = file.slice(root.length + 1);
        if (evidenceSurfacePattern.test(`/${workspacePath}`)) continue;
        discovered.push({
          path: workspacePath,
          policy: shared
            ? "shared"
            : workspacePath === tailwindStylesheet
            ? "tailwind"
            : "consumer",
        });
      }
    }
  }
  return discovered.sort((a, b) => a.path.localeCompare(b.path));
}

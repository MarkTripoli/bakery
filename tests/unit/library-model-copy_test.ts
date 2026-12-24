import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import catalog from "../../packages/i18n/locales/en.json" with { type: "json" };

const messages: Readonly<Record<string, string>> = catalog;

const pairKeys = [
  "batches.action.setDefaultAgents",
  "batches.banner.pausedAgents.admin",
  "batches.banner.pausedAgents.member",
  "batches.banner.pausedAgents.still",
  "batches.banner.pausedAgents.title",
  "files.library.kind.agent",
  "files.madeBy.agent",
  "files.madeBy.agentOnly",
  "files.root.library",
  "issues.next.askAdminDefaultAgents",
  "issues.next.setDefaultAgents",
  "issues.reason.default_agents_required",
  "issues.settings.workflow.defaultAgentsPage",
  "issues.settings.workflow.needsDefaultAgents",
  "issues.start.refused.agentOff",
  "issues.start.refused.reason.coding_agent_capability_denied",
  "issues.start.refused.reason.coding_agent_disabled",
  "issues.start.refused.reason.coding_agent_unbilled",
  "issues.start.refused.reason.coding_agent_unbound",
  "issues.start.refused.reason.coding_agent_unpriced",
  "issues.start.refused.reason.repair_agent_unavailable",
  "issues.start.refused.reason.review_agent_unavailable",
  "library.description",
  "library.editor.panel.agentFromSetup",
  "library.editor.seat.agent.choose",
  "library.editor.seat.agent.current",
  "library.editor.seat.agent.label",
  "library.editor.seat.kind.agent",
  "library.editor.task.claudeOnly",
  "library.editor.task.problem.claudeOnly",
  "library.editor.team.filled.agent",
  "library.editor.team.filled.stepCannotRun",
  "library.editor.team.notice",
  "library.evaluations.emptyDescription",
  "library.evaluations.intro",
  "library.evaluations.start.what.agent",
  "library.evaluations.start.what.choose",
  "library.evaluations.title.agent",
  "library.evaluations.title.agentUnversioned",
  "library.skill.files.versionsKept",
  "library.skill.turnOff.none",
  "library.skill.usedBy.agents",
  "library.skill.usedBy.updateAll.confirm",
  "library.skill.usedBy.updateAll.title",
  "library.skill.usedBy.updated",
  "library.skills.editor.noDraft.description",
  "library.skills.editor.publish.body",
  "library.skills.editor.untilPublish",
  "library.skills.update.aside.keep",
  "library.suggested.line.agents",
  "library.workflow.adminOnly",
  "library.workflow.editor.skills.empty",
  "library.workflow.steps.agent",
  "library.workflow.steps.agentUnknown",
  "library.workflow.steps.agentUnreadable",
  "settings.audit.kind.agent_definition",
  "settings.audit.kind.agent_version",
  "settings.defaultAgents.answering.label",
  "settings.defaultAgents.changed",
  "settings.defaultAgents.forbidden.title",
  "settings.defaultAgents.intro",
  "settings.defaultAgents.none",
  "settings.defaultAgents.reviewer.help",
  "settings.defaultAgents.reviewer.label",
  "settings.defaultAgents.saveError",
  "settings.defaultAgents.saved",
  "settings.defaultAgents.title",
  "settings.defaultAgents.warning.cannotAnswer.answering",
  "settings.defaultAgents.writer.label",
  "settings.landing.agents.title",
  "settings.roles.area.automation",
  "settings.roles.thing.agent",
  "settings.roles.thing.agentVersion",
  "settings.roles.thing.capabilityBinding",
  "shell.navigation.defaultAgents",
  "tasks.chat.answerer.label",
  "tasks.chat.unconfigured.choose",
  "tasks.chat.unconfigured.loading",
  "tasks.chat.unconfigured.member",
  "tasks.chat.unconfigured.more",
  "tasks.chat.unconfigured.none",
  "tasks.chat.unconfigured.pick",
  "tasks.chat.unconfigured.title",
  "tasks.composer.agent",
  "tasks.composer.agent.default",
  "tasks.composer.setup.coding_agent_capability_denied",
  "tasks.composer.setup.coding_agent_disabled",
  "tasks.composer.setup.coding_agent_unbilled",
  "tasks.composer.setup.coding_agent_unbound",
  "tasks.composer.setup.coding_agent_unpriced",
  "tasks.composer.setup.defaultAgentsPage",
  "tasks.composer.setup.default_reviewer_agent_unset",
  "tasks.composer.setup.default_reviewer_agent_unusable",
  "tasks.composer.setup.default_writer_agent_unset",
  "tasks.composer.setup.default_writer_agent_unusable",
  "tasks.composer.setup.repair_agent_unavailable",
  "tasks.composer.setup.review_agent_unavailable",
  "tasks.conversation.model.default",
  "tasks.conversation.model.defaultNote",
  "tasks.conversation.model.kept",
  "tasks.delivery.now.stopped.review.body",
  "tasks.delivery.now.stopped.review.signInExpired",
  "tasks.delivery.review.approved",
  "tasks.delivery.review.running",
  "tasks.run.handover.reason.native_evidence_mismatch",
  "tasks.run.handover.same",
  "tasks.run.outcome.quota.description",
  "tasks.run.outcome.quota.descriptionResets",
];

function visibleText(message: string): string {
  return message.replace(/\{\s*\w+\s*(?=[,}])/g, "{");
}

test("the Library has no copy for a models tab, rail section or title", () => {
  const removed = Object.keys(messages).filter((key) =>
    key === "library.tab.agents" || key.startsWith("library.agents.") ||
    key.startsWith("library.rail.agents.")
  );
  assertEquals(removed, []);
  assertEquals(
    messages["library.description"],
    "Workflows and skills your tasks use.",
  );
});

test("no copy that names a harness and model pair calls it an agent", () => {
  for (const key of pairKeys) {
    const message = messages[key];
    assert(message !== undefined, `${key} is missing`);
    assert(!/\bagents?\b/i.test(visibleText(message)), `${key}: ${message}`);
  }
});

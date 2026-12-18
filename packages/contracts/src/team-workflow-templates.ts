import { FREEFORM_READ_ONLY_TOOLS } from "./freeform-tools.ts";
import type { WorkflowPresetDocument } from "./workflow-presets.ts";

type Json = Readonly<Record<string, unknown>>;

export const TEAM_TEMPLATE_TEAMS = Object.freeze(
  ["sales", "support", "marketing", "finance"] as const,
);
export type TeamTemplateTeam = typeof TEAM_TEMPLATE_TEAMS[number];

export type TeamWorkflowTemplate = Readonly<{
  id: string;
  team: TeamTemplateTeam;
  definition: WorkflowPresetDocument;
}>;

const DETAILS = "$input.details";
const AGENT_BUDGET = { maxTurns: 20, timeout: "15m", maxCostUsd: 1 } as const;

type Words = Readonly<{ name: string; description: string }>;
type From = readonly (readonly [name: string, ref: string])[];

function agent(
  id: string,
  words: Words,
  prompt: string,
  from: From,
): Json {
  return Object.freeze({
    id,
    ...words,
    uses: "agent.freeform",
    role: "writer",
    inputs: Object.freeze(
      from.map(([name, ref]) => Object.freeze({ name, from: ref })),
    ),
    outputs: Object.freeze([Object.freeze({ name: id, kind: id })]),
    with: Object.freeze({
      prompt,
      ...AGENT_BUDGET,
      allowedTools: FREEFORM_READ_ONLY_TOOLS,
    }),
  });
}

const outputOf = (id: string): readonly [string, string] =>
  [id, `$step.${id}.outputs.${id}`] as const;

function ask(
  id: string,
  words: Words,
  prompt: string,
  to: string,
  answers: readonly (readonly [id: string, label: string])[],
  defaultAnswer: string,
): Json {
  return Object.freeze({
    id,
    ...words,
    uses: "human.ask",
    with: Object.freeze({
      prompt,
      to,
      answers: Object.freeze(
        answers.map(([key, label]) => Object.freeze({ id: key, label })),
      ),
      defaultAnswer,
      timeoutHours: 24,
    }),
  });
}

function onAnswer(
  id: string,
  askId: string,
  answer: string,
  then: readonly Json[],
  otherwise: readonly Json[],
): Json {
  return Object.freeze({
    id,
    branch: Object.freeze({
      when: `$step.${askId}.answer == "${answer}"`,
      then: Object.freeze([...then]),
      else: Object.freeze([...otherwise]),
    }),
  });
}

function approve(id: string, words: Words, prompt: string): Json {
  return Object.freeze({
    id,
    ...words,
    uses: "human.approval",
    with: Object.freeze({
      prompt,
      approveLabel: "Approve",
      rejectLabel: "Send back",
    }),
  });
}

function workflow(
  name: string,
  description: string,
  steps: readonly Json[],
): WorkflowPresetDocument {
  return Object.freeze({
    apiVersion: "bakery.dev/v1" as const,
    kind: "workflow" as const,
    name,
    description,
    inputs: Object.freeze({
      details: Object.freeze({ type: "string", required: true }),
    }),
    steps: Object.freeze([...steps]),
  });
}

const qualifyLeads = workflow(
  "qualify-inbound-leads",
  "Research each new lead, ask sales whether to take it, then write the right first email.",
  [
    agent(
      "research",
      {
        name: "Research the company",
        description: "An agent reads up on the company behind the lead.",
      },
      "Research the company behind this lead: what it does, its size, and how big a deal it could be.",
      [["lead", DETAILS]],
    ),
    ask(
      "take",
      {
        name: "Ask sales: take this lead?",
        description: "Someone in sales says whether to work the lead.",
      },
      "A new lead came in. Read the research and say whether sales should take it.",
      "@sales",
      [["yes", "Yes, take it"], ["no", "No, nurture it"]],
      "no",
    ),
    onAnswer(
      "taken",
      "take",
      "yes",
      [
        agent(
          "intro",
          {
            name: "Write the first email",
            description: "An agent writes a personal first email.",
          },
          "Write a short, personal first email to this lead using the research.",
          [["lead", DETAILS], outputOf("research")],
        ),
      ],
      [
        agent(
          "nurture",
          {
            name: "Write a nurture email",
            description: "An agent writes a friendly keep-in-touch email.",
          },
          "Write a friendly email that keeps this lead warm without a sales push.",
          [["lead", DETAILS], outputOf("research")],
        ),
      ],
    ),
  ],
);

const demoFollowUp = workflow(
  "follow-up-after-a-demo",
  "Turn demo notes into a recap for the customer and have the owner approve it.",
  [
    agent(
      "recap",
      {
        name: "Draft the recap",
        description: "An agent writes the recap from the call notes.",
      },
      "Write a clear recap of this demo for the customer: what we showed, what they asked, and the agreed next steps.",
      [["notes", DETAILS]],
    ),
    approve(
      "check",
      {
        name: "Approve the recap",
        description: "The owner reads the recap before it goes out.",
      },
      "Approve the demo recap.",
    ),
  ],
);

const triageTickets = workflow(
  "triage-new-tickets",
  "Read each new ticket, ask whether the agent can answer it, then answer or hand it to a person.",
  [
    agent(
      "triage",
      {
        name: "Read and sort the ticket",
        description: "An agent sums up the ticket and how urgent it is.",
      },
      "Read this support ticket. Say what the customer needs, how urgent it is, and whether a known answer exists.",
      [["ticket", DETAILS]],
    ),
    ask(
      "route",
      {
        name: "Ask support: answer or escalate?",
        description: "Someone in support picks the path.",
      },
      "Read the summary. Can the agent answer this ticket, or should a person take it?",
      "@support",
      [["answer", "The agent answers"], ["escalate", "A person takes it"]],
      "escalate",
    ),
    onAnswer(
      "routed",
      "route",
      "answer",
      [
        agent(
          "reply",
          {
            name: "Draft the answer",
            description: "An agent writes the reply to the customer.",
          },
          "Write a clear, kind reply that solves the customer's problem.",
          [["ticket", DETAILS], outputOf("triage")],
        ),
      ],
      [
        agent(
          "handoff",
          {
            name: "Write the hand-off note",
            description: "An agent writes what the person needs to know.",
          },
          "Write a short hand-off note for the person taking this ticket: the problem, what was tried, and what to do next.",
          [["ticket", DETAILS], outputOf("triage")],
        ),
      ],
    ),
  ],
);

const refunds = workflow(
  "approve-a-refund",
  "Check a refund request against the order, ask a lead to approve it, then tell the customer.",
  [
    agent(
      "order",
      {
        name: "Check the order",
        description: "An agent checks the request against the order.",
      },
      "Check this refund request: the order, the amount, and whether it fits the refund policy.",
      [["request", DETAILS]],
    ),
    ask(
      "decide",
      {
        name: "Ask a lead: approve the refund?",
        description: "A support lead approves or declines.",
      },
      "Read the order check. Approve this refund?",
      "@support-leads",
      [["yes", "Approve"], ["no", "Decline"]],
      "no",
    ),
    onAnswer(
      "decided",
      "decide",
      "yes",
      [
        agent(
          "approved",
          {
            name: "Write the refund note",
            description:
              "An agent tells the customer the refund is on its way.",
          },
          "Write a short note telling the customer their refund is approved and when it will arrive.",
          [["request", DETAILS], outputOf("order")],
        ),
      ],
      [
        agent(
          "declined",
          {
            name: "Write the decline note",
            description: "An agent explains the decision kindly.",
          },
          "Write a kind note explaining why the refund was declined and what the customer can do instead.",
          [["request", DETAILS], outputOf("order")],
        ),
      ],
    ),
  ],
);

const featureLaunch = workflow(
  "launch-a-feature",
  "Draft the announcement for a new feature and ask whether it needs a video script too.",
  [
    agent(
      "announce",
      {
        name: "Draft the announcement",
        description: "An agent writes the launch post.",
      },
      "Write a launch announcement for this feature: what it does, who it helps, and how to try it.",
      [["feature", DETAILS]],
    ),
    ask(
      "video",
      {
        name: "Ask marketing: make a video?",
        description: "Someone in marketing decides on a video.",
      },
      "Read the announcement. Does this launch need a video?",
      "@marketing",
      [["yes", "Yes, write a script"], ["no", "No video"]],
      "no",
    ),
    onAnswer(
      "wants_video",
      "video",
      "yes",
      [
        agent(
          "script",
          {
            name: "Write the video script",
            description: "An agent writes a short video script.",
          },
          "Write a 60-second video script that shows this feature in use.",
          [["feature", DETAILS], outputOf("announce")],
        ),
      ],
      [],
    ),
  ],
);

const contentDigest = workflow(
  "weekly-content-digest",
  "Gather what happened this week, draft a newsletter and have someone approve it.",
  [
    agent(
      "gather",
      {
        name: "Gather this week's news",
        description: "An agent lists what shipped and what happened.",
      },
      "From these notes, list what shipped and what happened this week, most important first.",
      [["week", DETAILS]],
    ),
    agent(
      "newsletter",
      {
        name: "Draft the newsletter",
        description: "An agent writes the newsletter from the list.",
      },
      "Write a friendly newsletter from this list, with a headline and one short paragraph per item.",
      [outputOf("gather")],
    ),
    approve(
      "check",
      {
        name: "Approve the newsletter",
        description: "Someone reads the newsletter before it goes out.",
      },
      "Approve this week's newsletter.",
    ),
  ],
);

const expenses = workflow(
  "approve-an-expense",
  "Check an expense against the policy, ask finance to approve it, then file or explain.",
  [
    agent(
      "policy",
      {
        name: "Check it against the policy",
        description: "An agent reads the receipt and the expense policy.",
      },
      "Read this expense and its receipt. Say the amount, the category, and whether it fits the expense policy.",
      [["expense", DETAILS]],
    ),
    ask(
      "decide",
      {
        name: "Ask finance: approve the expense?",
        description: "Someone in finance approves or declines.",
      },
      "Read the policy check. Approve this expense?",
      "@finance",
      [["yes", "Approve"], ["no", "Decline"]],
      "no",
    ),
    onAnswer(
      "decided",
      "decide",
      "yes",
      [
        agent(
          "file",
          {
            name: "Write the filing summary",
            description: "An agent writes the line for the books.",
          },
          "Write a one-line summary of this approved expense for the books: date, amount, category and who spent it.",
          [["expense", DETAILS], outputOf("policy")],
        ),
      ],
      [
        agent(
          "explain",
          {
            name: "Explain the decline",
            description: "An agent tells the person why it was declined.",
          },
          "Write a short, kind note explaining why this expense was declined and what to do instead.",
          [["expense", DETAILS], outputOf("policy")],
        ),
      ],
    ),
  ],
);

const lateInvoices = workflow(
  "chase-late-invoices",
  "Find invoices that are overdue, draft polite reminders and have finance approve them.",
  [
    agent(
      "overdue",
      {
        name: "Find the late invoices",
        description: "An agent lists invoices past their due date.",
      },
      "From this list, find every invoice past its due date. Give the customer, amount and days late.",
      [["invoices", DETAILS]],
    ),
    agent(
      "reminders",
      {
        name: "Draft the reminders",
        description: "An agent writes one polite reminder per invoice.",
      },
      "Write one short, polite reminder per late invoice. Be firmer for those more than 30 days late.",
      [outputOf("overdue")],
    ),
    approve(
      "check",
      {
        name: "Approve the reminders",
        description: "Someone in finance reads them before they go out.",
      },
      "Approve the invoice reminders.",
    ),
  ],
);

export const TEAM_WORKFLOW_TEMPLATES: readonly TeamWorkflowTemplate[] = Object
  .freeze([
    { id: "qualify-inbound-leads", team: "sales", definition: qualifyLeads },
    { id: "follow-up-after-a-demo", team: "sales", definition: demoFollowUp },
    { id: "triage-new-tickets", team: "support", definition: triageTickets },
    { id: "approve-a-refund", team: "support", definition: refunds },
    { id: "launch-a-feature", team: "marketing", definition: featureLaunch },
    {
      id: "weekly-content-digest",
      team: "marketing",
      definition: contentDigest,
    },
    { id: "approve-an-expense", team: "finance", definition: expenses },
    { id: "chase-late-invoices", team: "finance", definition: lateInvoices },
  ]);

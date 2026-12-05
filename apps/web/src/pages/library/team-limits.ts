import type { WorkflowCounterKey } from "@bakery/contracts/workflow-compiler/counters";

export const COUNTER_MESSAGES = {
  open_pull_requests: {
    name: "library.editor.team.counterName.openPullRequests",
    amount: "library.editor.team.counterAmount.openPullRequests",
    panel: "library.editor.team.panel.counter.openPullRequests",
  },
  items_held: {
    name: "library.editor.team.counterName.itemsHeld",
    amount: "library.editor.team.counterAmount.itemsHeld",
    panel: "library.editor.team.panel.counter.itemsHeld",
  },
  items_waiting_people: {
    name: "library.editor.team.counterName.itemsWaitingPeople",
    amount: "library.editor.team.counterAmount.itemsWaitingPeople",
    panel: "library.editor.team.panel.counter.itemsWaitingPeople",
  },
} as const satisfies Record<
  WorkflowCounterKey,
  { name: string; amount: string; panel: string }
>;

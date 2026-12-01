export const UPDATE_EVENT_KINDS = Object.freeze({
  Installed: "installed",
  Updated: "updated",
  RolledBack: "rolled_back",
  WentBack: "went_back",
  Refused: "refused",
  DecidedGoBack: "decided_go_back",
  DecidedStay: "decided_stay",
  Interrupted: "interrupted",
});

export const MOVE_EVENT_KINDS = Object.freeze([
  UPDATE_EVENT_KINDS.Installed,
  UPDATE_EVENT_KINDS.Updated,
  UPDATE_EVENT_KINDS.RolledBack,
]);

export const FAILURE_EVENT_KINDS = Object.freeze([
  UPDATE_EVENT_KINDS.WentBack,
  UPDATE_EVENT_KINDS.DecidedGoBack,
  UPDATE_EVENT_KINDS.DecidedStay,
  UPDATE_EVENT_KINDS.Interrupted,
]);

export const DECISION_EVENT_KINDS = Object.freeze([
  UPDATE_EVENT_KINDS.DecidedGoBack,
  UPDATE_EVENT_KINDS.DecidedStay,
]);

export const PAUSE_REFUSAL_CODES = Object.freeze({
  DRAIN_TIMEOUT: "DRAIN_TIMEOUT",
  INSTALLATION_RESTORING: "INSTALLATION_RESTORING",
  MAINTENANCE_HELD: "MAINTENANCE_HELD",
});

export const BLOCKED_RESUME_CODES = Object.freeze({
  UPDATE_STATE_MOVED: "UPDATE_STATE_MOVED",
  UPDATE_EFFECT_UNCERTAIN: "UPDATE_EFFECT_UNCERTAIN",
});

export const BLOCKED_RESUMES = Object.freeze(
  Object.values(BLOCKED_RESUME_CODES),
);

export const PAUSE_REFUSAL_EXIT_CODES = Object.freeze({
  DRAIN_TIMEOUT: 74,
  INSTALLATION_RESTORING: 75,
  MAINTENANCE_HELD: 76,
});

export const RESUME_REFUSAL_EXIT_CODES = Object.freeze({
  UPDATE_STATE_MOVED: 77,
  UPDATE_EFFECT_UNCERTAIN: 78,
});

export const UPDATE_REFUSAL_EXIT_CODES = Object.freeze({
  ...PAUSE_REFUSAL_EXIT_CODES,
  ...RESUME_REFUSAL_EXIT_CODES,
});

export const UPDATE_FLAGS = Object.freeze({
  AcceptMoved: "--accept-moved",
  Rollback: "--rollback",
});

export const JOURNAL_PHASES = Object.freeze({
  Preparing: "preparing",
  Migrating: "migrating",
  Switching: "switching",
  Enrollment: "enrollment",
  Background: "background",
  Committed: "committed",
});

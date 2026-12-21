import { z } from "zod";
import { WORKFLOW_COMPILER_LIMITS } from "./limits.ts";

/** Closed set of diagnostic codes. Every code is reachable and unit-tested. */
export const WORKFLOW_COMPILER_DIAGNOSTIC_CODES = Object.freeze(
  [
    // Foundations: decoding and the inert snapshot.
    "definition_syntax_invalid",
    "definition_duplicate_key",
    "definition_too_large",
    "definition_too_deep",
    "definition_too_many_values",
    "definition_value_unsupported",
    "definition_number_invalid",
    "definition_key_forbidden",
    "diagnostics_truncated",
    // The YAML 1.2 subset: what the YAML importer refuses before the JSON rules.
    "yaml_syntax_invalid",
    "yaml_tab_indent",
    "yaml_indent_mismatch",
    "yaml_colon_in_value",
    "yaml_colon_space_missing",
    "yaml_quote_unclosed",
    "yaml_bracket_unclosed",
    "yaml_multiple_documents",
    "yaml_alias_forbidden",
    "yaml_tag_forbidden",
    "yaml_merge_key_forbidden",
    // Expression grammar.
    "expression_syntax_invalid",
    "expression_too_long",
    "expression_too_deep",
    "expression_too_many_nodes",
    "expression_list_too_long",
    "expression_number_invalid",
    // Shape, identifiers, tagged values and normalization.
    "workflow_version_unsupported",
    "field_unknown",
    "field_missing",
    "field_invalid",
    "node_kind_invalid",
    "node_id_invalid",
    "node_id_duplicate",
    "node_id_reserved",
    "node_depth_exceeded",
    "node_count_exceeded",
    "input_name_invalid",
    "input_type_unsupported",
    "input_secret_forbidden",
    "output_name_invalid",
    "output_name_conflict",
    "value_reference_ambiguous",
    "literal_reserved_key",
    "reference_malformed",
    "reference_root_unknown",
    "reference_secret_forbidden",
    "repeat_seed_invalid",
    "repeat_outputs_invalid",
    "lane_workspace_invalid",
    "agent_binding_invalid",
    "step_agent_version_forbidden",
    "effect_key_invalid",
    "duration_invalid",
    "timeout_exceeds_ceiling",
    "limits_invalid",
    // Catalog and action resolution.
    "action_unknown",
    "action_schema_unresolved",
    "action_requires_invalid",
    "action_checks_invalid",
    "action_checks_unsupported",
    "action_limits_invalid",
    "action_skills_invalid",
    "action_role_invalid",
    "action_tools_invalid",
    "workflow_tools_invalid",
    "action_files_invalid",
    "action_workspace_invalid",
    "action_workspace_reviewer_write",
    "review_input_forbidden",
    "action_files_write_needs_grant",
    "action_sealed_invalid",
    "action_sealed_conflicts_files",
    "action_slots_invalid",
    "action_outputs_unsaved",
    "action_duplicate_field",
    "action_effect_key_required",
    "input_field_unknown",
    "input_field_missing",
    "wait_event_unknown",
    // Reference flow, needs and type check.
    "reference_future",
    "reference_self",
    "reference_skipped_step",
    "reference_unselected_branch",
    "reference_parallel_sibling",
    "reference_parallel_scope",
    "reference_repeat_scope",
    "reference_each_scope",
    "reference_route_scope",
    "reference_input_unknown",
    "reference_step_unknown",
    "reference_field_unknown",
    "reference_workspace_unknown",
    "needs_invalid",
    "needs_unknown",
    "needs_forward",
    "needs_cycle",
    "type_mismatch",
    "input_out_of_range",
    "condition_not_boolean",
    "expression_operand_invalid",
    "branch_outputs_invalid",
    // Bounds, worst case and plan.
    "retry_invalid",
    "retry_exceeds_registry",
    "retry_fault_unsupported",
    "repeat_max_invalid",
    "repeat_min_invalid",
    "repeat_allow_invalid",
    "repeat_exceeds_policy",
    "for_each_max_invalid",
    "for_each_as_invalid",
    "for_each_items_invalid",
    "for_each_parallel_workspace_write",
    "parallel_lanes_workspace_write",
    "route_shape_invalid",
    "route_max_hops_invalid",
    "route_ping_pong_invalid",
    "route_seats_invalid",
    "route_exits_invalid",
    "route_gate_invalid",
    "route_gate_cycle",
    "route_limit_invalid",
    "route_counter_invalid",
    "route_name_conflict",
    "route_seat_unknown",
    "route_seat_changes_continue",
    "route_target_unknown",
    "route_seat_unreachable",
    "route_seat_runs_itself",
    "route_exit_unreachable",
    "route_expansion_exceeded",
    // Calls and declared workflow outputs.
    "call_shape_invalid",
    "call_version_unavailable",
    "call_child_invalid",
    "call_input_unknown",
    "call_input_missing",
    "call_input_unusable",
    "call_depth_exceeded",
    "call_action_unsupported",
    "call_output_unknown",
    "workflow_outputs_invalid",
    "wait_shape_invalid",
    "wait_timeout_required",
    "switch_shape_invalid",
    "switch_case_id_invalid",
    "approval_wait_use_step",
    "parallel_lanes_invalid",
    "parallel_join_required",
    "parallel_failure_policy_required",
    "parallel_concurrency_invalid",
    "expansion_steps_exceeded",
    "expansion_attempts_exceeded",
    "expansion_wall_clock_exceeded",
    "expansion_cost_exceeded",
    // The repair block: it reviews its own result, and nothing merges before a review.
    "fix_loop_review_missing",
    "fix_loop_review_not_last",
    "merge_without_review",
  ] as const,
);

export type WorkflowCompilerDiagnosticCode =
  (typeof WORKFLOW_COMPILER_DIAGNOSTIC_CODES)[number];

/**
 * Frozen code to message table. Messages are fixed prose: they never contain
 * a submitted key, value, identifier, event name or expression text.
 */
export const WORKFLOW_COMPILER_MESSAGES: Readonly<
  Record<WorkflowCompilerDiagnosticCode, string>
> = Object.freeze({
  definition_syntax_invalid: "The definition is not valid JSON.",
  definition_duplicate_key: "An object repeats a member name.",
  definition_too_large: "The definition exceeds the size limit.",
  definition_too_deep: "The definition is nested too deeply.",
  definition_too_many_values: "The definition holds too many values.",
  definition_value_unsupported: "The definition holds a non-JSON value.",
  definition_number_invalid:
    "A number is not exactly representable as a finite JSON number.",
  definition_key_forbidden: "An object member name is forbidden.",
  diagnostics_truncated: "Further diagnostics were omitted.",
  yaml_syntax_invalid: "The definition is not valid YAML 1.2.",
  yaml_tab_indent:
    "This line starts with a tab. YAML only allows spaces for indenting.",
  yaml_indent_mismatch:
    "This line is indented differently from the lines around it.",
  yaml_colon_in_value:
    "A colon inside this value starts a new field, so the value stops there.",
  yaml_colon_space_missing: "This line needs a space after the colon.",
  yaml_quote_unclosed: "A quote on this line never closes.",
  yaml_bracket_unclosed:
    "This value starts with a bracket that never closes, so YAML reads it as a list or a group of fields.",
  yaml_multiple_documents: "The YAML text must hold exactly one document.",
  yaml_alias_forbidden: "A YAML anchor or alias is not allowed.",
  yaml_tag_forbidden: "A YAML tag or directive is not allowed.",
  yaml_merge_key_forbidden: "A YAML merge key is not allowed.",
  expression_syntax_invalid: "The expression is not valid.",
  expression_too_long: "The expression exceeds the length limit.",
  expression_too_deep: "The expression is nested too deeply.",
  expression_too_many_nodes: "The expression has too many nodes.",
  expression_list_too_long: "An expression list has too many items.",
  expression_number_invalid: "An expression number is not exact and finite.",
  workflow_version_unsupported:
    "The workflow apiVersion or kind is unsupported.",
  field_unknown: "A field is not allowed here.",
  field_missing: "A required field is missing.",
  field_invalid: "A field has an invalid shape.",
  node_kind_invalid: "A node must declare exactly one known kind.",
  node_id_invalid: "A node identifier is invalid.",
  node_id_duplicate: "A node identifier is already used in this scope.",
  node_id_reserved: "A node identifier is reserved in this scope.",
  node_depth_exceeded: "Nodes are nested too deeply.",
  node_count_exceeded: "The workflow has too many nodes.",
  input_name_invalid: "A workflow input name is invalid.",
  input_type_unsupported: "A workflow input type is not supported.",
  input_secret_forbidden: "A secret cannot be a workflow or action input.",
  output_name_invalid: "An output name is invalid.",
  output_name_conflict: "An output name collides with a child identifier.",
  value_reference_ambiguous: "A string mixes literal text with a reference.",
  literal_reserved_key: "A reserved key was used in a literal object.",
  reference_malformed: "A reference is malformed.",
  reference_root_unknown: "A reference root is unknown.",
  reference_secret_forbidden: "A reference reads a secret.",
  repeat_seed_invalid: "The repeat seed is invalid.",
  repeat_outputs_invalid: "The repeat outputs are invalid.",
  lane_workspace_invalid: "A lane workspace alias is invalid.",
  agent_binding_invalid: "An agent binding is invalid.",
  step_agent_version_forbidden: "A step cannot select an agent version.",
  effect_key_invalid: "The effect key is invalid.",
  duration_invalid: "A duration is malformed or below the minimum.",
  timeout_exceeds_ceiling: "A duration exceeds the allowed ceiling.",
  limits_invalid: "A limit is invalid.",
  action_unknown: "The action is not registered.",
  action_schema_unresolved: "The action schema cannot be resolved.",
  action_requires_invalid: "The declared capabilities are invalid.",
  action_checks_invalid: "A check name is not registered.",
  action_checks_unsupported: "The action does not accept checks.",
  action_limits_invalid: "An action limit is invalid.",
  action_skills_invalid:
    "The declared skill versions are invalid or not sorted and unique.",
  action_role_invalid: "The declared step role is invalid.",
  action_tools_invalid:
    "The step's tools are not sorted, unique references to entries and allowed tools of the workflow tools section.",
  workflow_tools_invalid:
    "The tools section is not a map of named connections, each with sorted, unique allowed tools and seats.",
  action_files_invalid:
    "The files section is not a read and write list of known areas without repeats.",
  action_files_write_needs_grant:
    "A files section can only narrow the default write areas; writing anywhere else needs a person's grant.",
  action_workspace_invalid:
    "The workspace is not an object with a lower-case name and an access of read or write.",
  action_workspace_reviewer_write:
    "A reviewer step reads its workspace and never writes it, so declare access read.",
  review_input_forbidden:
    "A reviewer step is never given a writers-only document, so remove this input or review a document anyone may read.",
  action_sealed_invalid: "The sealed field is true or false.",
  action_sealed_conflicts_files:
    "A sealed step reads only inputs and writes only outputs; a files section naming anything else contradicts it, so remove one of them.",
  action_slots_invalid:
    "A named input or output slot is invalid, repeated, or badly bound.",
  action_outputs_unsaved:
    "This step never saves this output. Only an agent.freeform or tool.call step saves one declared output; a review or repair step saves only its own record or receipt.",
  action_duplicate_field: "A field is supplied in two locations.",
  action_effect_key_required: "The action requires an effect key.",
  input_field_unknown: "The action input has an unknown field.",
  input_field_missing: "The action input is missing a required field.",
  wait_event_unknown: "The wait event is not known.",
  reference_future: "A reference reads a step that has not completed.",
  reference_self: "A step references itself.",
  reference_skipped_step: "A reference reads a step that may be skipped.",
  reference_unselected_branch:
    "A reference reads a step in an unselected branch arm.",
  reference_parallel_sibling:
    "A reference reads a sibling lane without depending on it.",
  reference_parallel_scope: "A reference reads inside a parallel lane.",
  reference_repeat_scope: "A reference is outside the repeat scope.",
  reference_each_scope:
    "A reference reads a forEach item or step from outside that loop.",
  reference_route_scope:
    "A reference reads a route seat; a seat's output is readable only through the route's exit, hops and summary.",
  reference_input_unknown: "A reference names an undeclared input.",
  reference_step_unknown: "A reference names an unknown step.",
  reference_field_unknown: "A reference names an unknown field.",
  reference_workspace_unknown:
    "A workspace reference names a workspace that no step declares.",
  needs_invalid: "The needs list is invalid.",
  needs_unknown: "The needs list names an unknown sibling.",
  needs_forward: "The needs list names a later sibling.",
  needs_cycle: "The needs graph contains a cycle.",
  type_mismatch: "A value does not match the expected type.",
  input_out_of_range: "A number is outside the range this action accepts.",
  condition_not_boolean: "A condition does not evaluate to a boolean.",
  expression_operand_invalid: "An expression operand has an invalid type.",
  branch_outputs_invalid: "The branch outputs are invalid.",
  retry_invalid: "The retry policy is invalid.",
  retry_exceeds_registry: "The retry policy exceeds the registry limit.",
  retry_fault_unsupported: "A retry fault is not supported by the action.",
  repeat_max_invalid: "The repeat max is invalid.",
  repeat_min_invalid: "The repeat min is invalid.",
  repeat_allow_invalid: "The repeat allow is invalid.",
  repeat_exceeds_policy: "The repeat max exceeds the repair-cycle policy.",
  for_each_max_invalid: "The forEach max must be a whole number from 1 to 12.",
  for_each_as_invalid:
    "The forEach item name is invalid or repeats an enclosing forEach's name.",
  for_each_items_invalid: "The forEach items must be a list.",
  for_each_parallel_workspace_write:
    "A parallel forEach step cannot write to the workspace. Set maxConcurrency to 1 or narrow the step's files.write paths.",
  parallel_lanes_workspace_write:
    "Only one parallel lane can write to the workspace. Narrow this step's files.write, or set the parallel step's maxConcurrency to 1. A step with no files section writes the workspace.",
  route_shape_invalid:
    "A route needs a route object with entry, maxHops, exits and seats, and each seat needs an id, handsTo and uses; a seat capacity, when given, is a whole number from 1 to 8.",
  route_max_hops_invalid:
    "The route maxHops must be a whole number from 1 to 50.",
  route_ping_pong_invalid:
    "The route maxPingPong must be a whole number from 1 to 50.",
  route_seats_invalid: "A route has 1 to 24 seats.",
  route_exits_invalid:
    "The route exits must be 1 to 8 unique identifiers, and escalate and blocked are reserved.",
  route_gate_invalid:
    "A route gate names a seat or exit of the route as to, lists 1 or more other seats of the route in after without repeats, and each to has at most one gate.",
  route_gate_cycle:
    "Route gates make seats wait on each other, so no gate can need a seat whose own gate needs it, directly or through other gates.",
  route_limit_invalid:
    "A route maxActiveItems and maxSessions are whole numbers 1 to 100; counterLimits lists 1 to 8 entries of counter, max (1 to 1000) and seats (seats of the route, without repeats).",
  route_counter_invalid:
    "A route counter limit names open_pull_requests, items_held or items_waiting_people, and each counter has at most one limit.",
  route_name_conflict: "A seat and an exit of one route share an id.",
  route_seat_unknown: "The route entry or escalation is not one of its seats.",
  route_seat_changes_continue:
    "A person's seat in a team cannot set onRequestChanges to continue: request changes ends the run there, and the person hands the work back to a seat to ask for more.",
  route_target_unknown:
    "A seat hands the work to something that is not a seat or exit of its route.",
  route_seat_unreachable:
    "No path from the entry seat reaches this seat, counting escalation as a path to the escalation seat.",
  route_seat_runs_itself:
    "This workflow would end up running itself. Choose another.",
  route_exit_unreachable: "No path from the entry seat reaches an exit.",
  route_expansion_exceeded:
    "The route's seats times its visits (maxHops, one extra turn per seat and one deciding visit) exceeds the expanded step limit of 1000.",
  call_shape_invalid:
    "A call needs a `call` object with a published `workflow` version id and, when the child declares inputs, a `with` object.",
  call_version_unavailable:
    "The called workflow version is not a published version of this organization.",
  call_child_invalid: "The called workflow version does not compile.",
  call_input_unknown:
    "The call names an input the called workflow does not declare.",
  call_input_missing:
    "The call leaves out a required input of the called workflow.",
  call_input_unusable:
    "A value the call passes cannot stand where the called workflow reads that input.",
  call_depth_exceeded:
    "Calls nest at most two levels: a workflow, its child and that child's own child.",
  call_action_unsupported:
    "A called workflow cannot use `tool.call` yet: a tool pin belongs to the version that holds the step.",
  call_output_unknown:
    "Only an output the called workflow declares can be read from a call; its inner steps and its outcome are not readable.",
  workflow_outputs_invalid:
    "A workflow output must be a name mapped to a `$step` reference.",
  wait_shape_invalid:
    "The wait must declare a duration, an event, or a date to wait until.",
  wait_timeout_required: "An event wait requires a timeout.",
  switch_shape_invalid:
    "The switch must list one to eight cases, each with an id, a when condition and steps, and may add default steps.",
  switch_case_id_invalid:
    "Each switch case needs its own id: a lower-case name other than default.",
  approval_wait_use_step:
    "Wait for a person with a `uses: human.approval` step: Bakery creates the approval and the step waits for the decision.",
  parallel_lanes_invalid: "The parallel lanes are invalid.",
  parallel_join_required: "The parallel join policy must be explicit.",
  parallel_failure_policy_required:
    "The parallel failure policy must be explicit.",
  parallel_concurrency_invalid: "The parallel concurrency is invalid.",
  expansion_steps_exceeded: "The expanded step count exceeds the limit.",
  expansion_attempts_exceeded:
    "The worst-case attempt count exceeds the limit.",
  expansion_wall_clock_exceeded: "The worst-case duration exceeds the limit.",
  expansion_cost_exceeded: "The worst-case cost exceeds the limit.",
  fix_loop_review_missing:
    "A block that repairs must contain an independent review.",
  fix_loop_review_not_last:
    "The independent review must be the last step of a block that repairs.",
  merge_without_review:
    "A merge must come after an independent review in a workflow that repairs.",
});

export const WORKFLOW_COMPILER_FIXES: Readonly<
  Partial<Record<WorkflowCompilerDiagnosticCode, string>>
> = Object.freeze({
  yaml_syntax_invalid:
    "Look for a missing colon, quote or bracket just before it.",
  yaml_tab_indent: "Replace the tabs with spaces.",
  yaml_indent_mismatch:
    "Line it up with the other fields at its level. Each level is two spaces.",
  yaml_colon_in_value: "Put the whole value in quotes.",
  yaml_colon_space_missing: "Add a space after the colon.",
  yaml_quote_unclosed: "Add the closing quote at the end of the value.",
  yaml_bracket_unclosed: "If the value is text, put all of it in quotes.",
  definition_duplicate_key: "Keep one and delete the other.",
  yaml_alias_forbidden: "Write the value out in full.",
  yaml_tag_forbidden: "Write the value out in full.",
  yaml_multiple_documents:
    "Keep one document: delete the --- line and everything after it.",
});

export const WorkflowCompilerDiagnosticSchema = z.object({
  path: z.string().max(2048).describe(
    "RFC 6901 JSON Pointer to the offending location, built only from safe segments and truncated to the nearest safe ancestor.",
  ),
  code: z.enum(WORKFLOW_COMPILER_DIAGNOSTIC_CODES).describe(
    "Stable machine-readable diagnostic code from the closed workflow compiler set.",
  ),
  message: z.string().max(200).describe(
    "Fixed prose for the code; never contains a submitted key, value, identifier or expression.",
  ),
  line: z.number().int().min(1).optional().describe(
    "One-based line in the submitted text where a text-level fault was found; absent for faults located only by path.",
  ),
  column: z.number().int().min(1).optional().describe(
    "One-based column on that line where the fault starts; present only with line.",
  ),
  fix: z.string().max(200).optional().describe(
    "Fixed prose naming the likely fix for the code; never contains submitted text.",
  ),
}).strict().describe(
  "One workflow compiler finding, located by JSON Pointer and explained by fixed prose that never echoes submitted values.",
);

export type WorkflowCompilerDiagnostic = {
  readonly path: string;
  readonly code: WorkflowCompilerDiagnosticCode;
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
  readonly fix?: string;
};

export type TextPosition = Readonly<{ line: number; column: number }>;

/** One pointer segment: an array index, or a candidate field name to vet. */
export type PointerSegment = string | number;

const SAFE_NAME_SEGMENT = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

/** True when a segment may appear in a diagnostic pointer. */
export function isSafePointerSegment(segment: PointerSegment): boolean {
  return typeof segment === "number"
    ? Number.isSafeInteger(segment) && segment >= 0
    : SAFE_NAME_SEGMENT.test(segment);
}

function escapeSegment(segment: PointerSegment): string {
  return String(segment).replaceAll("~", "~0").replaceAll("/", "~1");
}

/**
 * Builds a JSON Pointer from vetted segments. The first unsafe segment (a
 * negative or fractional index, or a name outside the safe pattern) truncates
 * the pointer to its parent, so a submitted key never reaches a diagnostic.
 */
export function pointerOf(segments: readonly PointerSegment[]): string {
  let result = "";
  for (const segment of segments) {
    if (!isSafePointerSegment(segment)) break;
    result += `/${escapeSegment(segment)}`;
  }
  return result;
}

export function diagnosticOf(
  path: string,
  code: WorkflowCompilerDiagnosticCode,
  position?: TextPosition,
): WorkflowCompilerDiagnostic {
  const fix = WORKFLOW_COMPILER_FIXES[code];
  return Object.freeze({
    path,
    code,
    message: WORKFLOW_COMPILER_MESSAGES[code],
    ...(position === undefined
      ? {}
      : { line: position.line, column: position.column }),
    ...(fix === undefined ? {} : { fix }),
  });
}

export type DiagnosticCollector = {
  /** Adds a diagnostic unless it is a duplicate or the cap was reached. */
  add(
    path: string,
    code: WorkflowCompilerDiagnosticCode,
    position?: TextPosition,
  ): void;
  /** Number of diagnostics held, not counting the truncation marker. */
  readonly size: number;
  /** True once a diagnostic was dropped for exceeding the cap. */
  readonly truncated: boolean;
  /** Ordered diagnostics, ending with `diagnostics_truncated` when capped. */
  list(): readonly WorkflowCompilerDiagnostic[];
};

/** Capped, de-duplicating collector. Holds at most the limit plus one marker. */
export function createDiagnosticCollector(
  limit: number = WORKFLOW_COMPILER_LIMITS.diagnostics,
): DiagnosticCollector {
  const held: WorkflowCompilerDiagnostic[] = [];
  const seen = new Set<string>();
  let truncated = false;
  return {
    add(path, code, position) {
      const key = `${code}\u0000${path}`;
      if (seen.has(key)) return;
      if (held.length >= limit) {
        truncated = true;
        return;
      }
      seen.add(key);
      held.push(diagnosticOf(path, code, position));
    },
    get size() {
      return held.length;
    },
    get truncated() {
      return truncated;
    },
    list() {
      return truncated
        ? [...held, diagnosticOf("", "diagnostics_truncated")]
        : [...held];
    },
  };
}

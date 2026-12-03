import { useCallback } from "react";
import type { Translator } from "@bakery/i18n";
import type { WorkflowDefinitionResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { presetCopy } from "../task-composer-labels.ts";

type Definition = Readonly<
  { definitionId: string; name: string | null; catalogKey: string | null }
>;

type NamedRun = Readonly<{
  candidateDefinition: Definition | null;
  baselineDefinition: Definition | null;
}>;

export function workflowTitle(
  t: Translator,
  workflow: WorkflowDefinitionResponse,
): string {
  return workflow.origin.kind === "catalog"
    ? presetCopy(t, workflow.origin.catalogKey ?? workflow.name).title
    : workflow.name;
}

export function useBuiltInNames() {
  const { translate } = useI18n();
  return useCallback(<Run extends NamedRun>(run: Run): Run => {
    const rename = <Held extends Definition | null>(definition: Held): Held =>
      definition === null || definition.catalogKey === null ? definition : {
        ...definition,
        name: presetCopy(translate, definition.catalogKey).title,
      };
    const candidateDefinition = rename(run.candidateDefinition);
    const baselineDefinition = rename(run.baselineDefinition);
    return candidateDefinition === run.candidateDefinition &&
        baselineDefinition === run.baselineDefinition
      ? run
      : { ...run, candidateDefinition, baselineDefinition };
  }, [translate]);
}

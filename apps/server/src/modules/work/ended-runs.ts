export const ENDED_RUN_STATUS_LIST = "('completed', 'failed', 'canceled')";

export function openSignOffOnEndedRun(question: string): string {
  return `${question}.status = 'open' and ${question}.subject_type = 'run_step' and exists (
    select 1 from bakery.workflow_runs as ended
     where ended.organization_id = ${question}.organization_id
       and ended.id = ${question}.run_id
       and ended.status in ${ENDED_RUN_STATUS_LIST}
  )`;
}

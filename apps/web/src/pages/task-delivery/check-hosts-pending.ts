type Read = Readonly<{ isLoading: boolean }>;

export function checkHostsPendingOf(
  reads: Readonly<{
    repositoryId: string | null;
    task: Read;
    repository: Read;
    hosts: Read;
  }>,
): boolean {
  return reads.repositoryId === null
    ? reads.task.isLoading
    : reads.repository.isLoading || reads.hosts.isLoading;
}

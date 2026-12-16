import { Skeleton } from "@/components/ui/skeleton";
import { LoadingArea } from "../shell/offline-read.tsx";

export function MachineLoading(
  { label, page = false }: { label: string; page?: boolean },
) {
  return (
    <LoadingArea page={page}>
      <div
        className="flex flex-col gap-2"
        role="status"
        aria-busy="true"
        aria-label={label}
      >
        <Skeleton className="h-10 w-full motion-reduce:animate-none" />
        <Skeleton className="h-10 w-full motion-reduce:animate-none" />
        <Skeleton className="h-10 w-full motion-reduce:animate-none" />
      </div>
    </LoadingArea>
  );
}

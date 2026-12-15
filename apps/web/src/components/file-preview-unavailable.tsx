import { FileIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";

export type FilePreviewAction =
  | Readonly<{ label: string; href: string }>
  | Readonly<{ label: string; onClick: () => void; disabled?: boolean }>;

export function FilePreviewUnavailable(
  { title, description, action }: Readonly<{
    title: string;
    description: string;
    action: FilePreviewAction;
  }>,
) {
  return (
    <Empty
      data-slot="file-preview-unavailable"
      className="gap-3 p-6 font-sans text-foreground md:p-6"
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileIcon aria-hidden="true" />
        </EmptyMedia>
        <h2 className="m-0 text-sm font-medium text-foreground">{title}</h2>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {"href" in action
          ? (
            <Button
              asChild
              size="sm"
              variant="outline"
              className="pointer-coarse:h-11"
            >
              <a href={action.href}>{action.label}</a>
            </Button>
          )
          : (
            <Button
              aria-disabled={action.disabled}
              onClick={action.onClick}
              size="sm"
              type="button"
              variant="outline"
              className="pointer-coarse:h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            >
              {action.label}
            </Button>
          )}
      </EmptyContent>
    </Empty>
  );
}

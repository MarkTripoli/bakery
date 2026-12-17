import type { HTMLAttributes, ReactNode } from "react";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { cn } from "@/lib/utils";

export function SettingsEmpty(
  {
    title,
    description,
    action,
    headingLevel = 2,
    className,
    ...props
  }:
    & Omit<HTMLAttributes<HTMLDivElement>, "title">
    & Readonly<{
      title: ReactNode;
      description?: ReactNode;
      action?: ReactNode;
      headingLevel?: 1 | 2 | 3;
    }>,
) {
  const Title = headingLevel === 1 ? "h1" : headingLevel === 3 ? "h3" : "h2";
  return (
    <Empty
      {...props}
      className={cn("gap-4 p-6 font-sans text-foreground md:p-8", className)}
      data-state="empty"
    >
      <EmptyHeader>
        <Title
          className={cn(
            "m-0 font-medium tracking-tight text-foreground",
            headingLevel === 1 ? "text-2xl font-semibold" : "text-lg",
          )}
        >
          {title}
        </Title>
        {description
          ? <EmptyDescription>{description}</EmptyDescription>
          : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

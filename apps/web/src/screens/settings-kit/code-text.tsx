export function CodeText(
  { children, after = "" }: Readonly<{ children: string; after?: string }>,
) {
  return (
    <span className="whitespace-nowrap">
      <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs break-all whitespace-normal">
        {children}
      </code>
      {after}
    </span>
  );
}

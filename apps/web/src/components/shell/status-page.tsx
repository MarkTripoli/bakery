import { type HTMLAttributes, type ReactNode, useEffect, useRef } from "react";
import { Scene, type SceneId } from "@/components/brand/scene";

export type StatusPageProps =
  & Omit<HTMLAttributes<HTMLElement>, "title" | "className" | "style">
  & Readonly<{
    scene: SceneId;
    title: string;
    description: string;
    detail?: ReactNode;
    action?: ReactNode;
  }>;

export function StatusPage(
  { action, description, detail, scene, title, ...props }: StatusPageProps,
) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      {...props}
      data-slot="status-page"
      data-scene={scene}
      className="mx-auto box-border flex max-w-[32.5rem] min-w-0 flex-col items-center gap-4 px-4 py-6 text-center font-sans max-md:in-data-[main-inset=padded]:px-0 md:px-6 md:py-10"
    >
      <div className="w-60 md:w-90 [&_img]:h-auto [&_img]:w-full">
        <Scene scene={scene} size="page" />
      </div>
      <h1
        className="m-0 text-[1.375rem]/7 font-medium wrap-anywhere text-foreground outline-hidden outline-transparent"
        ref={heading}
        tabIndex={-1}
        data-slot="status-title"
      >
        {title}
      </h1>
      <p className="m-0 text-sm wrap-anywhere text-muted-foreground">
        {description}
      </p>
      {detail
        ? (
          <div className="flex flex-wrap items-center justify-center gap-2 text-sm wrap-anywhere text-muted-foreground">
            {detail}
          </div>
        )
        : null}
      {action
        ? (
          <div className="flex self-stretch justify-center *:flex-1 md:self-auto md:*:flex-none">
            {action}
          </div>
        )
        : null}
    </section>
  );
}

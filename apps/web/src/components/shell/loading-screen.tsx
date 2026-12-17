import { Scene } from "@/components/brand/scene";

export function LoadingScreen({ message }: { readonly message: string }) {
  return (
    <div
      aria-busy="true"
      data-slot="loading-screen"
      role="status"
      className="box-border flex min-h-dvh flex-col items-center justify-center gap-4 bg-background p-6 font-sans"
    >
      <div className="w-[min(70%,22.5rem)] motion-safe:[&_img]:animate-[ui-skeleton-pulse_var(--duration-disclosure)_var(--ease-standard)_infinite_alternate] [&_img]:h-auto [&_img]:w-full">
        <Scene scene="loading" size="page" />
      </div>
      <p className="m-0 text-sm text-muted-foreground">{message}</p>
    </div>
  );
}

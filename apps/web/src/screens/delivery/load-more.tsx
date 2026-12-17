import { Button } from "@/components/ui/button";

export function LoadMore(
  { controlsLabel, label, loading, loadingLabel, name, onLoadMore }: Readonly<{
    controlsLabel: string;
    label: string;
    loading: boolean;
    loadingLabel: string;
    name: string;
    onLoadMore: () => void;
  }>,
) {
  return (
    <nav
      aria-label={`${controlsLabel} (loadMore ${
        loading ? "loading" : "ready"
      })`}
      className="flex justify-center"
    >
      <Button
        data-paged-more={name}
        disabled={loading}
        onClick={onLoadMore}
        variant="outline"
      >
        {loading ? loadingLabel : label}
      </Button>
    </nav>
  );
}

import { useEffect, useRef } from "react";

export function useHeldArt(source: string) {
  const held = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = new Image();
    image.src = source;
    held.current = image;
  }, [source]);
}

export type DeviceScreenPoint = { readonly x: number; readonly y: number };

type Extent = { readonly width: number; readonly height: number };

export function devicePointOf(
  glass: Extent & { readonly left: number; readonly top: number },
  image: Extent,
  client: DeviceScreenPoint,
): DeviceScreenPoint | null {
  if (glass.width <= 0 || glass.height <= 0) return null;
  const known = image.width > 0 && image.height > 0;
  const scale = known
    ? Math.min(glass.width / image.width, glass.height / image.height)
    : 1;
  const shownWidth = known ? image.width * scale : glass.width;
  const shownHeight = known ? image.height * scale : glass.height;
  const x = client.x - glass.left - (glass.width - shownWidth) / 2;
  const y = client.y - glass.top - (glass.height - shownHeight) / 2;
  if (x < 0 || y < 0 || x > shownWidth || y > shownHeight) return null;
  return { x: x / shownWidth, y: y / shownHeight };
}

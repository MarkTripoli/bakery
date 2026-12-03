export interface CanvasView {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface CanvasBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasRoom {
  readonly width: number;
  readonly height: number;
  readonly side: number;
  readonly end: number;
}

const within = (start: number, size: number, room: number, margin: number) =>
  Math.max(margin, Math.min(start, room - margin - size));

export function revealing(
  box: CanvasBox,
  view: CanvasView,
  room: CanvasRoom,
): CanvasView {
  const space = room.width - 2 * room.side;
  if (box.width <= 0 || space <= 0) return view;
  const zoom = Math.min(view.zoom, space / box.width);
  const middle = view.x + (box.x + box.width / 2) * view.zoom;
  const wide = box.width * zoom;
  const left = within(middle - wide / 2, wide, room.width, room.side);
  const top = within(
    view.y + box.y * view.zoom,
    box.height * zoom,
    room.height,
    room.end,
  );
  const next = { x: left - box.x * zoom, y: top - box.y * zoom, zoom };
  const still = Math.abs(next.x - view.x) < 0.5 &&
    Math.abs(next.y - view.y) < 0.5 && next.zoom === view.zoom;
  return still ? view : next;
}

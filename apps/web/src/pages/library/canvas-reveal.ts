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
  readonly floor: number;
}

export interface CanvasRest {
  readonly zoom: number;
  readonly middle: number;
  readonly y: number;
  readonly applied: number;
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
  const zoom = Math.min(view.zoom, Math.max(room.floor, space / box.width));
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

export function revealRunStep(
  box: CanvasBox,
  view: CanvasView,
  room: Readonly<{ width: number; height: number; side: number; end: number }>,
): CanvasView {
  return revealing(box, view, { ...room, floor: view.zoom });
}

function atZoom(box: CanvasBox, view: CanvasView, zoom: number): CanvasView {
  if (zoom === view.zoom) return view;
  return {
    x: view.x + (box.x + box.width / 2) * (view.zoom - zoom),
    y: view.y + box.y * (view.zoom - zoom),
    zoom,
  };
}

export function revealSelected(
  box: CanvasBox,
  view: CanvasView,
  room: CanvasRoom,
  rest: CanvasRest | null,
): { readonly view: CanvasView; readonly rest: CanvasRest | null } {
  const next = revealing(box, atZoom(box, view, rest?.zoom ?? view.zoom), room);
  if (rest === null && next.zoom === view.zoom) return { view: next, rest };
  const before = rest ?? {
    zoom: view.zoom,
    middle: (room.width / 2 - view.x) / view.zoom,
    y: view.y,
  };
  return { view: next, rest: { ...before, applied: next.zoom } };
}

export function viewBefore(rest: CanvasRest, width: number): CanvasView | null {
  if (rest.applied === rest.zoom) return null;
  return { x: width / 2 - rest.middle * rest.zoom, y: rest.y, zoom: rest.zoom };
}

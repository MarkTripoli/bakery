import {
  type HTMLAttributes,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export type LineChartPoint = Readonly<{ at: number; value: number }>;

export type LineChartGap = Readonly<{
  id: string;
  from: number;
  to: number;
  label: string;
  description: string;
}>;

const HEIGHT = 200;
const PAD = { top: 18, right: 12, bottom: 12, left: 44 };
const LABEL_WIDTH = 118;

function lineChartBands(
  gaps: readonly LineChartGap[],
  domain: readonly [number, number],
  width: number,
  pointCount: number,
) {
  const plotWidth = width - PAD.left - PAD.right;
  const across = (time: number) =>
    PAD.left +
    ((time - domain[0]) / Math.max(1, domain[1] - domain[0])) * plotWidth;
  const slot = plotWidth / Math.max(1, pointCount - 1);
  return gaps.map((gap) => {
    const left = Math.max(PAD.left, across(gap.from) - slot / 2);
    const right = Math.min(width - PAD.right, across(gap.to) + slot / 2);
    const bandWidth = Math.max(3, right - left);
    return {
      gap,
      left,
      width: bandWidth,
      labelVisible: bandWidth >= LABEL_WIDTH,
    };
  });
}

export function LineChart(
  {
    label,
    domain,
    pointCount,
    segments,
    gaps,
    maximum,
    maximumLabel,
    startLabel,
    endLabel,
    describe,
    ...props
  }:
    & Omit<HTMLAttributes<HTMLElement>, "title" | "className">
    & Readonly<{
      label: string;
      domain: readonly [number, number];
      pointCount: number;
      segments: readonly (readonly LineChartPoint[])[];
      gaps: readonly LineChartGap[];
      maximum: number;
      maximumLabel: string;
      startLabel: string;
      endLabel: string;
      describe: (hiddenGapLabels: readonly string[]) => ReactNode;
    }>,
) {
  const descriptionId = useId();
  const plot = useRef<SVGSVGElement>(null);
  const [measured, setMeasured] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = plot.current;
    if (element === null) return;
    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setMeasured(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const drawn = measured ?? 900;
  const plotWidth = drawn - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const across = (time: number) =>
    PAD.left +
    ((time - domain[0]) / Math.max(1, domain[1] - domain[0])) * plotWidth;
  const up = (value: number) =>
    PAD.top + plotHeight - (value / maximum) * plotHeight;
  const bands = lineChartBands(gaps, domain, drawn, pointCount);
  const hidden = bands.flatMap((band) =>
    band.labelVisible ? [] : [band.gap.description]
  );
  return (
    <figure {...props} className="m-0 flex min-w-0 flex-col gap-2">
      <svg
        aria-describedby={descriptionId}
        aria-label={label}
        className="block overflow-visible"
        height={HEIGHT}
        ref={plot}
        role="img"
        viewBox={`0 0 ${drawn} ${HEIGHT}`}
        width="100%"
      >
        {bands.map((band) => (
          <g key={band.gap.id}>
            <rect
              data-gap-band={band.gap.id}
              style={{ fill: "var(--color-muted)" }}
              height={plotHeight}
              width={band.width}
              x={band.left}
              y={PAD.top}
            />
            {band.labelVisible
              ? (
                <text
                  className="text-xs text-muted-foreground"
                  dominantBaseline="middle"
                  fill="currentColor"
                  textAnchor="middle"
                  x={band.left + band.width / 2}
                  y={PAD.top + plotHeight / 2}
                >
                  {band.gap.label}
                </text>
              )
              : null}
          </g>
        ))}
        {segments.map((segment) =>
          segment.length === 1
            ? (
              <circle
                className="text-foreground"
                cx={across(segment[0]!.at)}
                cy={up(segment[0]!.value)}
                data-chart-point={segment[0]!.at}
                fill="currentColor"
                key={segment[0]!.at}
                r={3}
              />
            )
            : (
              <path
                className="text-foreground"
                d={segment
                  .map((point, index) =>
                    `${index === 0 ? "M" : "L"}${across(point.at)} ${
                      up(point.value)
                    }`
                  )
                  .join(" ")}
                data-chart-line={segment[0]!.at}
                fill="none"
                key={segment[0]!.at}
                stroke="currentColor"
                strokeWidth={2}
              />
            )
        )}
        <text
          className="text-xs text-muted-foreground tabular-nums"
          data-chart-tick="max"
          fill="currentColor"
          textAnchor="end"
          x={PAD.left - 8}
          y={up(maximum) + 4}
        >
          {maximumLabel}
        </text>
      </svg>
      <div className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span>{startLabel}</span>
        <span data-chart-tick="last" data-placement="end">{endLabel}</span>
      </div>
      <figcaption className="text-sm text-muted-foreground" id={descriptionId}>
        {describe(hidden)}
      </figcaption>
    </figure>
  );
}

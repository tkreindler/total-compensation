import React, { useMemo } from "react";
import createPlotlyComponent from "react-plotly.js/factory";
// basic bundle (scatter/bar/pie) is a fraction of the full plotly.js and has everything we draw
import Plotly from "plotly.js-basic-dist-min";
import type { Data, Layout, Config } from "plotly.js";
import { Series } from "./ResponsePayload";
import { todayIso } from "./format";

export interface ChartTheme {
    ink: string;
    muted: string;
    grid: string;
    surface: string;
    accent: string;
    dark: boolean;
}

interface Props {
    series: Series[];
    startDate: string;
    endDate: string;
    theme: ChartTheme;
}

// calm, distinguishable palette; works on light and dark surfaces
const Plot = createPlotlyComponent(Plotly);

const PALETTE = [
    "#5B7CFA", "#2BB3A3", "#F2A541", "#E26D8F", "#8B6CEF",
    "#4FA3E0", "#7BC67E", "#E58A5B", "#B07CC6", "#5FC3C9",
    "#C9A227", "#7A8CA8",
];

const TOTAL = "Total Pay";
const INFLATION = "Inflation Adjusted Starting Pay";

function hexToRgba(hex: string, alpha: number): string {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** True when a series contributes nothing, so it can be left out of the legend. */
function isEmpty(s: Series): boolean {
    return s.y.length === 0 || s.y.every((v) => v === 0);
}

/**
 * Align a stacked step (`shape: "hv"`) series to the chart's master date grid.
 *
 * Plotly's `hv` step only draws a horizontal segment *between* consecutive points.
 * Without a closing `0` at the month immediately after a series ends, the final
 * active month would have zero width — causing stacked areas to drop 1 month
 * earlier than `Total Pay` and leaving a 1-month gap between back-to-back jobs.
 */
export function alignStackedSeries(s: Series, grid: string[]): { x: string[]; y: number[] } {
    if (grid.length === 0 || s.x.length === 0) {
        return { x: s.x, y: s.y };
    }
    const values = new Map<string, number>();
    for (let i = 0; i < s.x.length; i++) {
        values.set(s.x[i], s.y[i]);
    }
    const x: string[] = [];
    const y: number[] = [];
    for (let i = 0; i < grid.length; i++) {
        const d = grid[i];
        const v = values.get(d);
        if (v !== undefined) {
            x.push(d);
            y.push(v);
        } else if (i > 0 && values.has(grid[i - 1])) {
            x.push(d);
            y.push(0);
        }
    }
    return { x, y };
}

const FONT = 'Inter, ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif';

const CONFIG: Partial<Config> = {
    displaylogo: false,
    responsive: true,
    modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d", "toggleSpikelines"],
    toImageButtonOptions: { filename: "total-compensation", scale: 2 },
};

function Chart({ series, startDate, endDate, theme }: Props) {
    const grid = useMemo(() => {
        const total = series.find((s) => s.name === TOTAL);
        return total?.x ?? [];
    }, [series]);

    const data = useMemo<Data[]>(() => {
        let colorIndex = 0;
        return series
            .filter((s) => s.name === TOTAL || s.name === INFLATION || !isEmpty(s))
            .map((s): Data => {
                if (s.name === TOTAL) {
                    return {
                        name: s.name,
                        x: s.x,
                        y: s.y,
                        type: "scatter",
                        mode: "lines",
                        visible: true,
                        line: { shape: "hv", color: theme.ink, width: 2 },
                        hovertemplate: "<b>%{y:$,.0f}</b><extra>Total</extra>",
                    };
                }
                if (s.name === INFLATION) {
                    return {
                        name: s.name,
                        x: s.x,
                        y: s.y,
                        type: "scatter",
                        mode: "lines",
                        visible: true,
                        line: { shape: "hv", color: theme.accent, width: 1.75, dash: "dot" },
                        hovertemplate: "%{y:$,.0f}<extra>Starting pay + inflation</extra>",
                    };
                }
                const aligned = alignStackedSeries(s, grid);
                const color = PALETTE[colorIndex++ % PALETTE.length];
                return {
                    name: s.name,
                    x: aligned.x,
                    y: aligned.y,
                    type: "scatter",
                    mode: "lines",
                    stackgroup: s.stackgroup ?? "one",
                    line: { shape: "hv", color, width: 0.75 },
                    fillcolor: hexToRgba(color, theme.dark ? 0.55 : 0.7),
                    hovertemplate: "%{y:$,.0f}<extra>%{fullData.name}</extra>",
                };
            });
    }, [series, grid, theme]);

    const layout = useMemo<Partial<Layout>>(() => {
        const today = todayIso();
        const firstX = grid[0] ?? series.find((s) => s.x.length > 0)?.x[0] ?? startDate;
        const lastX = grid.length >= 2 ? grid[grid.length - 1] : endDate;
        const showToday = today >= firstX && today <= lastX;

        return {
            autosize: true,
            margin: { l: 8, r: 8, t: 8, b: 8 },
            paper_bgcolor: "rgba(0,0,0,0)",
            plot_bgcolor: "rgba(0,0,0,0)",
            font: { family: FONT, size: 12, color: theme.muted },
            hovermode: "x unified",
            hoverlabel: {
                namelength: -1,
                bgcolor: theme.surface,
                bordercolor: theme.grid,
                font: { family: FONT, size: 12, color: theme.ink },
            },
            xaxis: {
                type: "date",
                range: [firstX, lastX],
                showgrid: false,
                zeroline: false,
                linecolor: theme.grid,
                tickformat: "%b %Y",
                automargin: true,
                hoverformat: "%B %Y",
                fixedrange: false,
            },
            yaxis: {
                tickprefix: "$",
                tickformat: "~s",
                gridcolor: theme.grid,
                zeroline: false,
                automargin: true,
                rangemode: "tozero",
            },
            legend: {
                orientation: "h",
                x: 0,
                y: -0.12,
                yanchor: "top",
                font: { size: 12, color: theme.muted },
                itemclick: "toggle",
                itemdoubleclick: "toggleothers",
            },
            shapes: showToday ? [{
                type: "line",
                xref: "x", x0: today, x1: today,
                yref: "paper", y0: 0, y1: 1,
                line: { color: theme.muted, width: 1, dash: "dash" },
            }] : [],
            annotations: showToday ? [{
                x: today, xref: "x", y: 1, yref: "paper",
                text: "Today", showarrow: false, xanchor: "left", yanchor: "top", xshift: 4,
                font: { size: 11, color: theme.muted },
            }] : [],
        };
    }, [grid, series, startDate, endDate, theme]);

    return (
        <Plot
            className="chart__plot"
            data={data}
            layout={layout}
            config={CONFIG}
            useResizeHandler
            style={{ width: "100%", height: "100%" }}
        />
    );
}

export default React.memo(Chart);

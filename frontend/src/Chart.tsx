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

export default function Chart({ series, startDate, endDate, theme }: Props) {
    const data = useMemo<Data[]>(() => {
        let colorIndex = 0;
        return series
            .filter((s) => s.name === TOTAL || s.name === INFLATION || !isEmpty(s))
            .map((s): Data => {
                const base = {
                    name: s.name,
                    x: s.x,
                    y: s.y,
                    type: "scatter" as const,
                    hovertemplate: "%{y:$,.0f}<extra>%{fullData.name}</extra>",
                };
                if (s.name === TOTAL) {
                    return {
                        ...base,
                        mode: "lines",
                        visible: true,
                        line: { shape: "hv", color: theme.ink, width: 2 },
                        hovertemplate: "<b>%{y:$,.0f}</b><extra>Total</extra>",
                    };
                }
                if (s.name === INFLATION) {
                    return {
                        ...base,
                        mode: "lines",
                        visible: true,
                        line: { shape: "hv", color: theme.accent, width: 1.75, dash: "dot" },
                        hovertemplate: "%{y:$,.0f}<extra>Starting pay + inflation</extra>",
                    };
                }
                const color = PALETTE[colorIndex++ % PALETTE.length];
                return {
                    ...base,
                    mode: "lines",
                    stackgroup: s.stackgroup ?? "one",
                    line: { shape: "hv", color, width: 0.75 },
                    fillcolor: hexToRgba(color, theme.dark ? 0.55 : 0.7),
                };
            });
    }, [series, theme]);

    const today = todayIso();
    const showToday = today >= startDate && today <= endDate;
    const firstX = series.find((s) => s.x.length > 0)?.x[0] ?? startDate;
    const font = 'Inter, ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif';

    const layout: Partial<Layout> = {
        autosize: true,
        margin: { l: 8, r: 8, t: 8, b: 8 },
        paper_bgcolor: "rgba(0,0,0,0)",
        plot_bgcolor: "rgba(0,0,0,0)",
        font: { family: font, size: 12, color: theme.muted },
        hovermode: "x unified",
        hoverlabel: {
            namelength: -1,
            bgcolor: theme.surface,
            bordercolor: theme.grid,
            font: { family: font, size: 12, color: theme.ink },
        },
        xaxis: {
            type: "date",
            range: [firstX, endDate],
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

    const config: Partial<Config> = {
        displaylogo: false,
        responsive: true,
        modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d", "toggleSpikelines"],
        toImageButtonOptions: { filename: "total-compensation", scale: 2 },
    };

    return (
        <Plot
            className="chart__plot"
            data={data}
            layout={layout}
            config={config}
            useResizeHandler
            style={{ width: "100%", height: "100%" }}
        />
    );
}

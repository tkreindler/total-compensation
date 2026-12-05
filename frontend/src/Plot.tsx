import RequestPayload from "./RequestPayload";
import React, { useState } from "react";
import ResponsePayload from "./ResponsePayload";
import Plot from "react-plotly.js";


interface PlotData
{
    // cached request to see if we should repeat the request
    "request": RequestPayload

    // response payload from the api
    "response": ResponsePayload
}

interface State
{
    "plotData": PlotData | undefined,
    "error": { request: RequestPayload, message: string } | undefined
}
interface Props
{
    "request": RequestPayload | undefined
}

const PlotlyPlot: React.FC<Props> = ({ request }) =>
{
    const doAsyncRequest = async (request: RequestPayload) =>
    {
        // hit the API to do the processing
        // Use relative path to work in all environments (dev, Docker, production)
        const response = await fetch("/api/v1.0/plot/", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            mode: "cors",
            body: JSON.stringify(request)
        });

        if (!response.ok)
        {
            throw new Error(`Plot request failed (HTTP ${response.status}).`);
        }

        const data: ResponsePayload = await response.json()

        console.log("finished async plot request")
        
        const pretty = JSON.stringify(data, null, 4)
        console.log(pretty)

        console.log()

        // set state to asynchronously reload with the graph
        setState(prevState => ({
            ...prevState,
            error: undefined,
            plotData: {
                ...prevState.plotData,
                request: request,
                response: data,
            }
        }));
    }

    // Create a state to store the input fields
    const [state, setState] = useState<State>({ "plotData": undefined, "error": undefined });

    if (!request)
    {
        return (
            <div></div>
        )
    }

    const today = new Date();

    if (state.error && state.error.request === request)
    {
        return (
            <div role="alert" style={{ color: "red" }}>{state.error.message}</div>
        )
    }

    if (!state.plotData ||
        state.plotData.request !== request)
    {
        console.log("kicked off async plot request")

        const pretty = JSON.stringify(request, null, 4)
        console.log(pretty)

        doAsyncRequest(request)
            .catch(err =>
            {
                console.error(err);
                const message = err instanceof Error ? err.message : "Failed to load plot.";
                setState(prevState => ({
                    ...prevState,
                    error: { request, message }
                }));
            })
        
        return(
            <div>Loading...</div>
        )
    }

    // has to be non null as in the check above
    const plotData: PlotData = state.plotData;

    const todayLine: Partial<Plotly.Shape> = {
        type: 'line',
        yref: 'paper', y0: 0, y1: 1,
        xref: 'x', x0: today, x1: today,
        line: {
            color: 'red',
            width: 2
        }
    }
    
    const firstX = plotData.response[0]?.x[0] ?? request.misc.startDate;

    const layout: Partial<Plotly.Layout> = {
        title: {
            text: "Total Compensation"
        },
        xaxis: {
            title: {
                text: "Date"
            },
            type: 'date',
            range: [firstX, request.misc.endDate],
        },
        yaxis: {
            title: {
                text: "Money (USD)"
            },
            tickprefix: "$",
            tickformat: ",.2f",
            automargin: true,
        },
        shapes: [
            todayLine
        ],
        // -1 stops plotly truncating series names like "Microsoft Base Pay" at 15 characters
        hoverlabel: {
            namelength: -1
        }
    };

    const data: any[] = [...plotData.response]

    // Style the inflation line to be visible and distinctive
    for (const series of data) {
        if (series.name && series.name.includes("Inflation")) {
            series.visible = true;  // Make visible by default
            series.line = {
                ...series.line,
                dash: "dash",  // Dashed line style
                color: "orange",  // Distinctive color
                width: 2
            };
            // Don't include in stack group
            delete series.stackgroup;
        }
    }

    return (
        <div>
            <Plot style={{width: "90%", left: "auto", right: "auto"}}
                data={data}
                layout={layout}
            />
        </div>
    )
}

export default PlotlyPlot;
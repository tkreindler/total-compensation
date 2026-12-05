/** A Plotly trace as produced by the backend. */
export interface Series {
    name: string;
    x: string[];
    y: number[];
    type?: string;
    stackgroup?: string;
    visible?: boolean | "legendonly";
    line?: { shape?: string };
}

export interface Summary {
    startDate: string;
    endDate: string;
    jobCount: number;
    seriesCount: number;
    totalPay: {
        first: number;
        last: number;
        current: number | null;
        peak: { date: string; value: number };
    } | null;
}

/** Response of POST /api/v2/plot */
interface ResponsePayload {
    series: Series[];
    warnings: string[];
    summary: Summary;
}

export default ResponsePayload;

export interface FieldError {
    /** Location in the request, e.g. "jobs[0].stocks[1].ticker" ("" for the whole payload) */
    path: string;
    message: string;
}

/** Body of every non-2xx API response */
export interface ApiErrorBody {
    error: {
        code: string;
        message: string;
        details?: FieldError[];
    };
}

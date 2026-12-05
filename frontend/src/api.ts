import RequestPayload from "./RequestPayload";
import ResponsePayload, { ApiErrorBody, FieldError } from "./ResponsePayload";

export const PLOT_URL = "/api/v2/plot";
const TIMEOUT_MS = 90_000;

export type PlotErrorKind = "validation" | "network" | "timeout" | "server" | "unavailable";

export class PlotError extends Error {
    kind: PlotErrorKind;
    status?: number;
    details: FieldError[];

    constructor(kind: PlotErrorKind, message: string, details: FieldError[] = [], status?: number) {
        super(message);
        this.name = "PlotError";
        this.kind = kind;
        this.details = details;
        this.status = status;
    }

    /** Whether trying again unchanged could plausibly succeed. */
    get retryable(): boolean {
        return this.kind !== "validation";
    }
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const error = (value as { error?: unknown }).error;
    return typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string";
}

function isResponsePayload(value: unknown): value is ResponsePayload {
    return typeof value === "object" && value !== null && Array.isArray((value as { series?: unknown }).series);
}

function fallbackMessage(status: number): { kind: PlotErrorKind; message: string } {
    if (status === 502 || status === 503 || status === 504) {
        return {
            kind: "unavailable",
            message: `The server is temporarily unavailable (HTTP ${status}). It may be starting up, so try again in a moment.`,
        };
    }
    if (status === 404) {
        return { kind: "server", message: "The chart API wasn't found (HTTP 404). The backend may be out of date." };
    }
    return { kind: "server", message: `The server ran into a problem (HTTP ${status}). Please try again.` };
}

/**
 * Ask the backend to compute chart series. Always resolves to a payload or throws a PlotError
 * whose message is safe to show to the user. Aborts via `signal` reject with an AbortError.
 */
export async function fetchPlot(payload: RequestPayload, signal?: AbortSignal): Promise<ResponsePayload> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort);

    let response: Response;
    try {
        response = await fetch(PLOT_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });
    } catch (err) {
        if (timedOut) {
            throw new PlotError("timeout", "The server took too long to respond. It may be waking up; try again in a moment.");
        }
        if (signal?.aborted) {
            throw err;
        }
        throw new PlotError("network", "Couldn't reach the server. Check your internet connection and try again.");
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    }

    let body: unknown = undefined;
    try {
        body = await response.json();
    } catch {
        // non-JSON bodies (proxy error pages etc.) are handled below
    }

    if (!response.ok) {
        if (isApiErrorBody(body)) {
            const { code, message, details } = body.error;
            const kind: PlotErrorKind =
                response.status === 400 || response.status === 422 ? "validation"
                : code === "market_data_unavailable" ? "unavailable"
                : "server";
            throw new PlotError(kind, message, details ?? [], response.status);
        }
        const { kind, message } = fallbackMessage(response.status);
        throw new PlotError(kind, message, [], response.status);
    }

    if (!isResponsePayload(body)) {
        throw new PlotError("server", "The server sent back a response the app couldn't read. Please try again.");
    }
    return { series: body.series, warnings: body.warnings ?? [], summary: body.summary };
}

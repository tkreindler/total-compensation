import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { defaultRequestPayload } from "./RequestPayload";
import { fetchPlot, PlotError } from "./api";

function mockFetch(impl: () => Promise<Partial<Response>>) {
    const fn = jest.fn(impl);
    (globalThis as { fetch: unknown }).fetch = fn;
    return fn;
}

function jsonResponse(status: number, body: unknown): Promise<Partial<Response>> {
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
}

afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
});

describe("fetchPlot", () => {
    test("returns series, warnings and summary on success", async () => {
        const fetchFn = mockFetch(() => jsonResponse(200, { series: [{ name: "Total Pay", x: [], y: [] }], summary: { totalPay: null } }));
        const result = await fetchPlot(defaultRequestPayload);
        expect(result.series).toHaveLength(1);
        expect(result.warnings).toEqual([]);
        expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    test("surfaces structured validation errors with field paths", async () => {
        mockFetch(() => jsonResponse(422, {
            error: { code: "invalid_ticker", message: "Couldn't find stock prices for \"ZZZZ\".", details: [{ path: "jobs[0].stocks[0].ticker", message: "Invalid" }] },
        }));
        const err = await fetchPlot(defaultRequestPayload).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PlotError);
        const plotError = err as PlotError;
        expect(plotError.kind).toBe("validation");
        expect(plotError.retryable).toBe(false);
        expect(plotError.message).toContain("ZZZZ");
        expect(plotError.details[0].path).toBe("jobs[0].stocks[0].ticker");
    });

    test("explains gateway errors with non-JSON bodies", async () => {
        mockFetch(() => Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new SyntaxError("Unexpected token <")) }));
        const err = (await fetchPlot(defaultRequestPayload).catch((e: unknown) => e)) as PlotError;
        expect(err.kind).toBe("unavailable");
        expect(err.retryable).toBe(true);
        expect(err.message).toMatch(/temporarily unavailable/);
    });

    test("explains network failures", async () => {
        mockFetch(() => Promise.reject(new TypeError("Failed to fetch")));
        const err = (await fetchPlot(defaultRequestPayload).catch((e: unknown) => e)) as PlotError;
        expect(err.kind).toBe("network");
        expect(err.message).toMatch(/Couldn't reach the server/);
    });

    test("rejects unexpected success bodies", async () => {
        mockFetch(() => jsonResponse(200, ["old", "format"]));
        const err = (await fetchPlot(defaultRequestPayload).catch((e: unknown) => e)) as PlotError;
        expect(err.kind).toBe("server");
    });
});

import { describe, expect, test } from "@jest/globals";
import { alignStackedSeries } from "./Chart";
import type { Series } from "./ResponsePayload";

const mkSeries = (name: string, x: string[], y: number[]): Series => ({
    name,
    x,
    y,
    type: "scatter",
    stackgroup: "one",
});

describe("alignStackedSeries", () => {
    const grid = ["2025-04-01", "2025-05-01", "2025-06-01", "2025-07-01", "2025-08-01"];

    test("adds a closing zero point on the month after a series ends so hv steps fill the last active month", () => {
        const job1 = mkSeries("Acme Base Pay", ["2025-04-01", "2025-05-01", "2025-06-01"], [150000, 150000, 150000]);
        const aligned = alignStackedSeries(job1, grid);

        expect(aligned.x).toEqual(["2025-04-01", "2025-05-01", "2025-06-01", "2025-07-01"]);
        expect(aligned.y).toEqual([150000, 150000, 150000, 0]);
    });

    test("does not emit leading zeros before a later job starts", () => {
        const job2 = mkSeries("Globex Base Pay", ["2025-07-01", "2025-08-01"], [200000, 200000]);
        const aligned = alignStackedSeries(job2, grid);

        expect(aligned.x).toEqual(["2025-07-01", "2025-08-01"]);
        expect(aligned.y).toEqual([200000, 200000]);
    });

    test("handles a gap in the middle of a series cleanly", () => {
        const gapped = mkSeries("Award", ["2025-04-01", "2025-07-01"], [10000, 12000]);
        const aligned = alignStackedSeries(gapped, grid);

        expect(aligned.x).toEqual(["2025-04-01", "2025-05-01", "2025-07-01", "2025-08-01"]);
        expect(aligned.y).toEqual([10000, 0, 12000, 0]);
    });
});

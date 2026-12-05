import { describe, expect, test } from "@jest/globals";
import { defaultRequestPayload } from "./RequestPayload";
import { fieldId, isValidDate, jobIndexOf, validatePayload } from "./validate";

const clone = () => JSON.parse(JSON.stringify(defaultRequestPayload)) as typeof defaultRequestPayload;

describe("validatePayload", () => {
    test("default payload is valid", () => {
        expect(validatePayload(defaultRequestPayload)).toEqual({});
    });

    test("reports problems by field path", () => {
        const p = clone();
        p.misc.endDate = "2020-01-01";
        p.jobs[0].name = " ";
        p.jobs[0].pay[0].amount = NaN;
        p.jobs[0].stocks[0].ticker = "not a ticker";
        p.jobs[0].stocks[0].endDate = p.jobs[0].stocks[0].startDate;
        p.jobs[0].bonus.default = -0.1;
        expect(Object.keys(validatePayload(p)).sort()).toEqual([
            "jobs[0].bonus.default",
            "jobs[0].name",
            "jobs[0].pay[0].amount",
            "jobs[0].stocks[0].endDate",
            "jobs[0].stocks[0].ticker",
            "misc.endDate",
        ]);
    });

    test("requires at least one job and one salary", () => {
        const p = clone();
        p.jobs[0].pay = [];
        expect(validatePayload(p)["jobs[0].pay"]).toMatch(/at least one salary/);
        p.jobs = [];
        expect(validatePayload(p).jobs).toMatch(/at least one job/);
    });

    test("job end before start is rejected but empty end is fine", () => {
        const p = clone();
        p.jobs[0].endDate = "2021-01-01";
        expect(validatePayload(p)["jobs[0].endDate"]).toBeDefined();
        p.jobs[0].endDate = "";
        expect(validatePayload(p)["jobs[0].endDate"]).toBeUndefined();
    });
});

describe("helpers", () => {
    test("isValidDate rejects impossible dates", () => {
        expect(isValidDate("2024-02-29")).toBe(true);
        expect(isValidDate("2023-02-29")).toBe(false);
        expect(isValidDate("2024-1-1")).toBe(false);
    });

    test("jobIndexOf and fieldId", () => {
        expect(jobIndexOf("jobs[3].stocks[0].ticker")).toBe(3);
        expect(jobIndexOf("misc.startDate")).toBeNull();
        expect(fieldId("jobs[0].pay[1].amount")).toBe("f-jobs-0-pay-1-amount");
    });
});

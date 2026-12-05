import { describe, expect, test } from "@jest/globals";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Editor from "./Editor";
import RequestPayload, { detectFormat, parseRequestPayload, serializeRequestPayload } from "./RequestPayload";
import { validatePayload } from "./validate";

function renderEditor(payload: RequestPayload): string {
    return renderToStaticMarkup(
        React.createElement(Editor, {
            payload,
            errors: validatePayload(payload),
            expanded: payload.jobs.map(() => true),
            onToggle: () => {},
            onChange: () => {},
            onAddJob: () => {},
            onRemoveJob: () => {},
            onDuplicateJob: () => {},
        })
    );
}

describe("parseRequestPayload", () => {
    test("parses multi-company JSON payload and renders the editor without crashing", () => {
        const raw = JSON.stringify({
            jobs: [
                {
                    name: "Microsoft",
                    startDate: "2022-01-10",
                    endDate: "",
                    pay: [
                        { startDate: "2022-01-10", amount: 121100 },
                        { startDate: "2026-09-01", amount: 187520 }
                    ],
                    bonus: {
                        default: 0.18,
                        past: [
                            { endDate: "2022-09-01", amount: 8000 },
                            { endDate: "2026-09-01", amount: 30000 }
                        ]
                    },
                    signingBonus: {
                        amount: 50000,
                        duration: { years: 2, months: 0 }
                    },
                    stocks: [
                        {
                            name: "On Hire Stock Award",
                            ticker: "MSFT",
                            shares: 433,
                            startDate: "2022-01-10",
                            endDate: "2025-08-15"
                        },
                        {
                            name: "FY26 Annual Stock Award",
                            ticker: "MSFT",
                            shares: 93,
                            startDate: "2026-08-31",
                            endDate: "2031-08-31"
                        }
                    ]
                }
            ],
            misc: {
                startDate: "2022-01-10",
                endDate: "2028-01-10",
                predictedInflation: 1.03
            }
        });

        const parsed = parseRequestPayload(raw);
        expect(parsed.jobs).toHaveLength(1);
        expect(parsed.jobs[0].name).toBe("Microsoft");
        expect(parsed.jobs[0].stocks).toHaveLength(2);
        expect(parsed.misc.endDate).toBe("2028-01-10");

        const html = renderEditor(parsed);
        expect(html).toContain("Microsoft");
        expect(html).toContain("On Hire Stock Award");
        expect(html).toContain("FY26 Annual Stock Award");
        expect(validatePayload(parsed)).toEqual({});
        expect(detectFormat(raw)).toBe("multi-company");
        // export -> import round trips without loss
        expect(parseRequestPayload(serializeRequestPayload(parsed))).toEqual(parsed);
    });

    test("migrates legacy single-company JSON with multiplier bonuses to multi-company schema", () => {
        const legacy = JSON.stringify({
            base: {
                name: "Base Pay",
                pay: [
                    { startDate: "2022-01-10", amount: 120000 },
                    { startDate: "2023-09-01", amount: 150000 }
                ]
            },
            bonus: {
                annual: {
                    name: "Annual Bonus",
                    default: 0.15,
                    past: [
                        { endDate: "2022-09-01", multiplier: 0.1 },
                        { endDate: "2024-09-01", amount: 25000 }
                    ]
                },
                signing: {
                    name: "Signing Bonus",
                    amount: 50000,
                    duration: { years: 2, months: 0 }
                }
            },
            stocks: [
                {
                    name: "On Hire Stock Award",
                    ticker: "MSFT",
                    shares: 100,
                    startDate: "2022-01-10",
                    endDate: "2025-08-15"
                }
            ],
            misc: {
                startDate: "2022-01-10",
                endDate: "2026-01-10",
                predictedInflation: 1.03
            }
        });

        const parsed = parseRequestPayload(legacy);
        expect(parsed.jobs).toHaveLength(1);
        expect(parsed.jobs[0].startDate).toBe("2022-01-10");
        expect(parsed.jobs[0].bonus.default).toBe(0.15);
        expect(parsed.jobs[0].bonus.past).toEqual([
            { endDate: "2022-09-01", amount: 12000 },
            { endDate: "2024-09-01", amount: 25000 }
        ]);
        expect(parsed.jobs[0].signingBonus.amount).toBe(50000);
        expect(parsed.jobs[0].stocks).toHaveLength(1);

        const html = renderEditor(parsed);
        expect(html).toContain("On Hire Stock Award");
        expect(detectFormat(legacy)).toBe("legacy");
        expect(validatePayload(parsed)).toEqual({});
    });

    test("rejects malformed or unrecognized JSON with clear errors", () => {
        expect(() => parseRequestPayload("{not json")).toThrow(/Invalid JSON file/i);
        expect(() => parseRequestPayload("[]")).toThrow(/expected a JSON object/i);
        expect(() => parseRequestPayload(JSON.stringify({ jobs: [] }))).toThrow(/missing "misc"/i);
        expect(() =>
            parseRequestPayload(JSON.stringify({ misc: { startDate: "2022-01-01", endDate: "2026-01-01", predictedInflation: 1.03 } }))
        ).toThrow(/Unrecognized compensation file format/i);
    });

    test("parses a full-size v2 example file", () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const example = require("./fixtures/multi-company.json");
        const parsed = parseRequestPayload(JSON.stringify(example));
        expect(parsed.jobs[0].pay).toHaveLength(9);
        expect(parsed.jobs[0].bonus.past).toHaveLength(5);
        expect(parsed.jobs[0].stocks).toHaveLength(6);
        expect(validatePayload(parsed)).toEqual({});
        expect(parsed).toEqual(example);
    });
});

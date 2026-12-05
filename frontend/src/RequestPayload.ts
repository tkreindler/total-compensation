interface RequestPayload {
    jobs: Job[];
    misc: Misc;
}

export default RequestPayload

export interface Job {
    name: string;
    startDate: string;
    // empty means still employed there
    endDate: string;
    pay: Pay[];
    bonus: Bonus;
    signingBonus: SigningBonus;
    stocks: Stock[];
}

export interface Pay {
    startDate: string;
    amount: number;
}

export interface Bonus {
    // percent of base pay used to predict bonuses that haven't happened yet
    default: number;
    past: PastBonus[];
}

export interface PastBonus {
    endDate: string;
    amount: number;
}

export interface SigningBonus {
    amount: number;
    duration: {
        years: number;
        months: number;
    };
}

export interface Stock {
    name: string;
    ticker: string;
    shares: number;
    startDate: string;
    endDate: string;
}

export interface Misc {
    startDate: string;
    endDate: string;
    predictedInflation: number;
}

export const defaultRequestPayload: RequestPayload = {
    "jobs": [
        {
            "name": "My Job",
            "startDate": "2022-01-10",
            "endDate": "",
            "pay": [
                {
                    "startDate": "2022-01-10",
                    "amount": 100000
                }
            ],
            "bonus": {
                "default": 0.10,
                "past": []
            },
            "signingBonus": {
                "amount": 10000,
                "duration": {
                    "years": 1,
                    "months": 0
                }
            },
            "stocks": [
                {
                    "name": "On Hire Stock Award",
                    "ticker": "MSFT",
                    "shares": 100,
                    "startDate": "2022-01-10",
                    "endDate": "2025-08-15"
                }
            ]
        }
    ],
    "misc": {
        "startDate": "2022-01-10",
        "endDate": "2026-01-10",
        "predictedInflation": 1.03
    }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
    return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
    const num = typeof value === "number" ? value : Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function normalizePay(raw: unknown): Pay[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw.filter(isRecord).map((entry) => ({
        startDate: asString(entry.startDate),
        amount: asNumber(entry.amount, 0),
    }));
}

function normalizeStocks(raw: unknown): Stock[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw.filter(isRecord).map((entry) => ({
        name: asString(entry.name),
        ticker: asString(entry.ticker),
        shares: asNumber(entry.shares, 0),
        startDate: asString(entry.startDate),
        endDate: asString(entry.endDate),
    }));
}

function normalizeSigningBonus(raw: unknown): SigningBonus {
    const record = isRecord(raw) ? raw : {};
    const duration = isRecord(record.duration) ? record.duration : {};
    return {
        amount: asNumber(record.amount, 0),
        duration: {
            years: asNumber(duration.years, 0),
            months: asNumber(duration.months, 0),
        },
    };
}

function basePayAt(payList: Pay[], date: string): number {
    const sorted = [...payList].sort((a, b) => (a.startDate < b.startDate ? 1 : -1));
    for (const pay of sorted) {
        if (date > pay.startDate) {
            return pay.amount;
        }
    }
    return 0;
}

function normalizePastBonuses(raw: unknown, payList: Pay[]): PastBonus[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw.filter(isRecord).map((entry) => {
        const endDate = asString(entry.endDate);
        let amount: number;
        if (entry.amount !== undefined) {
            amount = asNumber(entry.amount, 0);
        } else if (entry.multiplier !== undefined) {
            // Migrate legacy percentage-based past bonuses into cash amounts
            const multiplier = asNumber(entry.multiplier, 0);
            amount = Math.round(basePayAt(payList, endDate) * multiplier * 100) / 100;
        } else {
            amount = 0;
        }
        return { endDate, amount };
    });
}

function normalizeJob(raw: unknown, fallbackStartDate: string): Job {
    if (!isRecord(raw)) {
        throw new Error("Each entry in \"jobs\" must be an object.");
    }
    const pay = normalizePay(raw.pay);
    const bonus = isRecord(raw.bonus) ? raw.bonus : {};
    return {
        name: asString(raw.name, "My Job"),
        startDate: asString(raw.startDate, fallbackStartDate),
        endDate: asString(raw.endDate, ""),
        pay,
        bonus: {
            default: asNumber(bonus.default, 0),
            past: normalizePastBonuses(bonus.past, pay),
        },
        signingBonus: normalizeSigningBonus(raw.signingBonus),
        stocks: normalizeStocks(raw.stocks),
    };
}

/**
 * Parse and validate an imported JSON string into a RequestPayload.
 * Supports both the current multi-company schema (`jobs` + `misc`) and
 * legacy single-company exports (`base` + `bonus` + `stocks` + `misc`).
 */
export function parseRequestPayload(raw: string): RequestPayload {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid JSON file: ${detail}`);
    }

    if (!isRecord(parsed)) {
        throw new Error("Invalid compensation file: expected a JSON object.");
    }

    if (!isRecord(parsed.misc)) {
        throw new Error("Invalid compensation file: missing \"misc\" section.");
    }

    const misc: Misc = {
        startDate: asString(parsed.misc.startDate, defaultRequestPayload.misc.startDate),
        endDate: asString(parsed.misc.endDate, defaultRequestPayload.misc.endDate),
        predictedInflation: asNumber(parsed.misc.predictedInflation, defaultRequestPayload.misc.predictedInflation),
    };

    if (Array.isArray(parsed.jobs)) {
        return {
            jobs: parsed.jobs.map((job) => normalizeJob(job, misc.startDate)),
            misc,
        };
    }

    // Legacy single-company schema: { base, bonus: { annual, signing }, stocks, misc }
    if (isRecord(parsed.base) && isRecord(parsed.bonus)) {
        const pay = normalizePay(parsed.base.pay);
        const annual = isRecord(parsed.bonus.annual) ? parsed.bonus.annual : {};
        const earliestPayDate = pay.length > 0
            ? [...pay].sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0].startDate
            : misc.startDate;

        const migratedJob: Job = {
            name: "My Job",
            startDate: earliestPayDate || misc.startDate,
            endDate: "",
            pay,
            bonus: {
                default: asNumber(annual.default, 0),
                past: normalizePastBonuses(annual.past, pay),
            },
            signingBonus: normalizeSigningBonus(parsed.bonus.signing),
            stocks: normalizeStocks(parsed.stocks),
        };

        return {
            jobs: [migratedJob],
            misc,
        };
    }

    throw new Error(
        "Unrecognized compensation file format: expected a \"jobs\" array (or legacy single-company format) and \"misc\" section."
    );
}

/** Which schema a raw import uses, so the UI can say when a legacy file was converted. */
export function detectFormat(raw: string): "multi-company" | "legacy" | "unknown" {
    try {
        const parsed: unknown = JSON.parse(raw);
        if (isRecord(parsed)) {
            if (Array.isArray(parsed.jobs)) {
                return "multi-company";
            }
            if (isRecord(parsed.base) && isRecord(parsed.bonus)) {
                return "legacy";
            }
        }
    } catch {
        // fall through
    }
    return "unknown";
}

/** Pretty-printed JSON in the same v2 format that parseRequestPayload accepts. */
export function serializeRequestPayload(payload: RequestPayload): string {
    return JSON.stringify(payload, null, 4);
}

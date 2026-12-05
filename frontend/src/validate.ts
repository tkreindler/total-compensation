import RequestPayload, { Job } from "./RequestPayload";

/** Map from field path (e.g. "jobs[0].pay[1].amount") to a human readable problem. */
export type Errors = Record<string, string>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TICKER = /^[A-Za-z0-9.\-^=]{1,15}$/;

export function isValidDate(value: string): boolean {
    if (!ISO_DATE.test(value)) {
        return false;
    }
    const d = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

class Checker {
    errors: Errors = {};

    add(path: string, message: string) {
        if (!(path in this.errors)) {
            this.errors[path] = message;
        }
    }

    date(value: string, path: string, label: string, allowEmpty = false): boolean {
        if (allowEmpty && value === "") {
            return false;
        }
        if (!value) {
            this.add(path, `${label} is required.`);
            return false;
        }
        if (!isValidDate(value)) {
            this.add(path, `${label} must be a valid date.`);
            return false;
        }
        return true;
    }

    number(value: number, path: string, label: string, min?: number, max?: number) {
        if (typeof value !== "number" || !Number.isFinite(value)) {
            this.add(path, `${label} is required.`);
        } else if (min !== undefined && value < min) {
            this.add(path, `${label} can't be less than ${min}.`);
        } else if (max !== undefined && value > max) {
            this.add(path, `${label} can't be more than ${max}.`);
        }
    }

    text(value: string, path: string, label: string): boolean {
        if (!value || !value.trim()) {
            this.add(path, `${label} is required.`);
            return false;
        }
        return true;
    }
}

function checkJob(c: Checker, job: Job, p: string) {
    c.text(job.name, `${p}.name`, "Company name");
    const hasStart = c.date(job.startDate, `${p}.startDate`, "Start date");
    const hasEnd = c.date(job.endDate, `${p}.endDate`, "End date", true);
    if (hasStart && hasEnd && job.endDate < job.startDate) {
        c.add(`${p}.endDate`, "End date must be on or after the start date.");
    }

    if (job.pay.length === 0) {
        c.add(`${p}.pay`, "Add at least one salary so base pay can be plotted.");
    }
    job.pay.forEach((pay, i) => {
        c.date(pay.startDate, `${p}.pay[${i}].startDate`, "Effective date");
        c.number(pay.amount, `${p}.pay[${i}].amount`, "Salary", 0);
    });

    // bonus target is stored as a fraction; the UI shows it as a percentage
    c.number(job.bonus.default, `${p}.bonus.default`, "Bonus target", 0, 10);
    job.bonus.past.forEach((bonus, i) => {
        c.date(bonus.endDate, `${p}.bonus.past[${i}].endDate`, "Paid date");
        c.number(bonus.amount, `${p}.bonus.past[${i}].amount`, "Bonus amount", 0);
    });

    c.number(job.signingBonus.amount, `${p}.signingBonus.amount`, "Signing bonus", 0);
    c.number(job.signingBonus.duration.years, `${p}.signingBonus.duration.years`, "Years", 0, 100);
    c.number(job.signingBonus.duration.months, `${p}.signingBonus.duration.months`, "Months", 0, 100);

    job.stocks.forEach((stock, i) => {
        const s = `${p}.stocks[${i}]`;
        c.text(stock.name, `${s}.name`, "Award name");
        if (c.text(stock.ticker, `${s}.ticker`, "Ticker") && !TICKER.test(stock.ticker.trim())) {
            c.add(`${s}.ticker`, "Use a stock ticker like MSFT or GOOGL.");
        }
        c.number(stock.shares, `${s}.shares`, "Shares", 0);
        const a = c.date(stock.startDate, `${s}.startDate`, "Vest start");
        const b = c.date(stock.endDate, `${s}.endDate`, "Vest end");
        if (a && b && stock.endDate <= stock.startDate) {
            c.add(`${s}.endDate`, "Vest end must be after vest start.");
        }
    });
}

/** Client-side mirror of backend/validation.py so problems show up instantly. */
export function validatePayload(payload: RequestPayload): Errors {
    const c = new Checker();
    const { misc } = payload;

    const a = c.date(misc.startDate, "misc.startDate", "Chart start");
    const b = c.date(misc.endDate, "misc.endDate", "Chart end");
    if (a && b && misc.endDate <= misc.startDate) {
        c.add("misc.endDate", "Chart end must be after chart start.");
    }
    c.number(misc.predictedInflation, "misc.predictedInflation", "Inflation", 0.5, 2);

    if (payload.jobs.length === 0) {
        c.add("jobs", "Add at least one job to see your compensation.");
    }
    payload.jobs.forEach((job, i) => checkJob(c, job, `jobs[${i}]`));

    return c.errors;
}

/** Index of the job a field path belongs to, if any. */
export function jobIndexOf(path: string): number | null {
    const m = /^jobs\[(\d+)\]/.exec(path);
    return m ? Number(m[1]) : null;
}

/** DOM id used for the input bound to a path, so errors can focus their field. */
export function fieldId(path: string): string {
    return `f-${path.replace(/[^A-Za-z0-9]+/g, "-")}`;
}

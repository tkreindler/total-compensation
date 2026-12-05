import React from "react";
import RequestPayload, { Job, Misc, PastBonus, Pay, Stock } from "./RequestPayload";
import { Errors } from "./validate";
import { Field, IconButton, Icons, NumberField, TextField } from "./fields";
import { addYears, formatMonth, formatMoney, plural, todayIso } from "./format";

type Update<T> = (fn: (value: T) => T) => void;

/* ---------- global settings ---------- */

interface SettingsProps {
    misc: Misc;
    errors: Errors;
    onChange: Update<Misc>;
}

export function Settings({ misc, errors, onChange }: SettingsProps) {
    return (
        <section className="panel" aria-labelledby="settings-title">
            <header className="panel__head">
                <h2 id="settings-title" className="panel__title">Chart settings</h2>
            </header>
            <div className="grid grid--3">
                <TextField type="date" label="From" path="misc.startDate" value={misc.startDate}
                    error={errors["misc.startDate"]}
                    onChange={(v) => onChange((m) => ({ ...m, startDate: v }))} />
                <TextField type="date" label="To" path="misc.endDate" value={misc.endDate}
                    error={errors["misc.endDate"]}
                    onChange={(v) => onChange((m) => ({ ...m, endDate: v }))} />
                <NumberField label="Future inflation" path="misc.predictedInflation" value={misc.predictedInflation}
                    scale={100} offset={-100} suffix="% / yr"
                    error={errors["misc.predictedInflation"]}
                    hint="Also used to project stock prices."
                    onChange={(v) => onChange((m) => ({ ...m, predictedInflation: v }))} />
            </div>
        </section>
    );
}

/* ---------- job card ---------- */

interface JobCardProps {
    job: Job;
    index: number;
    errors: Errors;
    expanded: boolean;
    canRemove: boolean;
    onToggle: () => void;
    onChange: Update<Job>;
    onRemove: () => void;
    onDuplicate: () => void;
}

function replaceAt<T>(list: T[], index: number, value: T): T[] {
    return list.map((item, i) => (i === index ? value : item));
}

function removeAt<T>(list: T[], index: number): T[] {
    return list.filter((_, i) => i !== index);
}

function latest(dates: string[]): string | undefined {
    return [...dates].filter(Boolean).sort().pop();
}

function errorCount(errors: Errors, prefix: string): number {
    return Object.keys(errors).filter((k) => k === prefix || k.startsWith(`${prefix}.`) || k.startsWith(`${prefix}[`)).length;
}

function Section({ title, count, action, children }: { title: string; count?: string; action?: React.ReactNode; children: React.ReactNode }) {
    return (
        <div className="section">
            <div className="section__head">
                <h4 className="section__title">{title}{count && <span className="section__count">{count}</span>}</h4>
                {action}
            </div>
            {children}
        </div>
    );
}

function AddButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
    return (
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClick}>
            {Icons.plus}<span>{children}</span>
        </button>
    );
}

export function JobCard({ job, index, errors, expanded, canRemove, onToggle, onChange, onRemove, onDuplicate }: JobCardProps) {
    const p = `jobs[${index}]`;
    const problems = errorCount(errors, p);
    const current = job.pay.length ? [...job.pay].sort((a, b) => (a.startDate < b.startDate ? 1 : -1))[0].amount : NaN;
    const range = `${job.startDate ? formatMonth(job.startDate) : "?"} – ${job.endDate ? formatMonth(job.endDate) : "Present"}`;
    const bodyId = `${p}-body`;

    const setPay = (pay: Pay[]) => onChange((j) => ({ ...j, pay }));
    const setPast = (past: PastBonus[]) => onChange((j) => ({ ...j, bonus: { ...j.bonus, past } }));
    const setStocks = (stocks: Stock[]) => onChange((j) => ({ ...j, stocks }));

    return (
        <article className={`job${expanded ? " job--open" : ""}`}>
            <header className="job__head">
                <button type="button" className="job__toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
                    <span className="job__chevron">{Icons.chevron}</span>
                    <span className="job__heading">
                        <span className="job__name">{job.name.trim() || "Untitled job"}</span>
                        <span className="job__meta">
                            {range}
                            {Number.isFinite(current) && current > 0 && <> · {formatMoney(current)} base</>}
                            {job.stocks.length > 0 && <> · {plural(job.stocks.length, "award")}</>}
                        </span>
                    </span>
                    {problems > 0 && <span className="badge badge--danger">{plural(problems, "issue")}</span>}
                </button>
                <div className="job__actions">
                    <IconButton label={`Duplicate ${job.name || "job"}`} icon={Icons.copy} onClick={onDuplicate} />
                    <IconButton label={`Remove ${job.name || "job"}`} icon={Icons.trash} onClick={onRemove} disabled={!canRemove}
                        className="icon-btn--danger" />
                </div>
            </header>

            {expanded && (
                <div className="job__body" id={bodyId}>
                    <div className="grid grid--3">
                        <TextField label="Company" path={`${p}.name`} value={job.name} placeholder="e.g. Microsoft"
                            error={errors[`${p}.name`]}
                            onChange={(v) => onChange((j) => ({ ...j, name: v }))} />
                        <TextField type="date" label="Started" path={`${p}.startDate`} value={job.startDate}
                            error={errors[`${p}.startDate`]}
                            onChange={(v) => onChange((j) => ({ ...j, startDate: v }))} />
                        <Field label="Ended" path={`${p}.endDate`} error={errors[`${p}.endDate`]}>
                            {({ id, invalid, describedBy }) => (
                                <div className="end-date">
                                    {job.endDate !== "" ? (
                                        <input id={id} className="input" type="date" value={job.endDate}
                                            aria-invalid={invalid} aria-describedby={describedBy}
                                            onChange={(e) => onChange((j) => ({ ...j, endDate: e.target.value }))} />
                                    ) : (
                                        <span id={id} className="input input--static">Present</span>
                                    )}
                                    <label className="check">
                                        <input type="checkbox" checked={job.endDate === ""}
                                            onChange={(e) => onChange((j) => ({ ...j, endDate: e.target.checked ? "" : todayIso() }))} />
                                        <span>Current</span>
                                    </label>
                                </div>
                            )}
                        </Field>
                    </div>

                    <Section title="Base salary" count={job.pay.length ? String(job.pay.length) : undefined}
                        action={<AddButton onClick={() => setPay([...job.pay, {
                            startDate: latest(job.pay.map((x) => x.startDate)) ? addYears(latest(job.pay.map((x) => x.startDate))!, 1) : job.startDate,
                            amount: job.pay.length ? job.pay[job.pay.length - 1].amount : NaN,
                        }])}>Raise</AddButton>}>
                        {errors[`${p}.pay`] && <p className="field__error">{errors[`${p}.pay`]}</p>}
                        <div className="rows">
                            {job.pay.map((pay, i) => (
                                <div className="row" key={i}>
                                    <TextField type="date" label="Effective" path={`${p}.pay[${i}].startDate`} value={pay.startDate}
                                        error={errors[`${p}.pay[${i}].startDate`]}
                                        onChange={(v) => setPay(replaceAt(job.pay, i, { ...pay, startDate: v }))} />
                                    <NumberField label="Annual salary" path={`${p}.pay[${i}].amount`} value={pay.amount}
                                        prefix="$" grouping error={errors[`${p}.pay[${i}].amount`]}
                                        onChange={(v) => setPay(replaceAt(job.pay, i, { ...pay, amount: v }))} />
                                    <IconButton label="Remove salary" icon={Icons.close} className="row__remove"
                                        onClick={() => setPay(removeAt(job.pay, i))} />
                                </div>
                            ))}
                        </div>
                    </Section>

                    <Section title="Annual bonus"
                        action={<AddButton onClick={() => setPast([...job.bonus.past, {
                            endDate: latest(job.bonus.past.map((x) => x.endDate)) ? addYears(latest(job.bonus.past.map((x) => x.endDate))!, 1) : addYears(job.startDate || todayIso(), 1),
                            amount: NaN,
                        }])}>Past bonus</AddButton>}>
                        <div className="grid grid--3">
                            <NumberField label="Target" path={`${p}.bonus.default`} value={job.bonus.default}
                                scale={100} suffix="% of base" error={errors[`${p}.bonus.default`]}
                                hint="Projects years without a recorded bonus."
                                onChange={(v) => onChange((j) => ({ ...j, bonus: { ...j.bonus, default: v } }))} />
                        </div>
                        {job.bonus.past.length > 0 && (
                            <div className="rows">
                                {job.bonus.past.map((bonus, i) => (
                                    <div className="row" key={i}>
                                        <TextField type="date" label="Paid on" path={`${p}.bonus.past[${i}].endDate`} value={bonus.endDate}
                                            error={errors[`${p}.bonus.past[${i}].endDate`]}
                                            hint={i === 0 ? "Covers the 12 months before." : undefined}
                                            onChange={(v) => setPast(replaceAt(job.bonus.past, i, { ...bonus, endDate: v }))} />
                                        <NumberField label="Amount" path={`${p}.bonus.past[${i}].amount`} value={bonus.amount}
                                            prefix="$" grouping error={errors[`${p}.bonus.past[${i}].amount`]}
                                            onChange={(v) => setPast(replaceAt(job.bonus.past, i, { ...bonus, amount: v }))} />
                                        <IconButton label="Remove bonus" icon={Icons.close} className="row__remove"
                                            onClick={() => setPast(removeAt(job.bonus.past, i))} />
                                    </div>
                                ))}
                            </div>
                        )}
                    </Section>

                    <Section title="Signing bonus">
                        <div className="grid grid--3">
                            <NumberField label="Amount" path={`${p}.signingBonus.amount`} value={job.signingBonus.amount}
                                prefix="$" grouping error={errors[`${p}.signingBonus.amount`]}
                                onChange={(v) => onChange((j) => ({ ...j, signingBonus: { ...j.signingBonus, amount: v } }))} />
                            <NumberField label="Paid over" path={`${p}.signingBonus.duration.years`} value={job.signingBonus.duration.years}
                                suffix="years" error={errors[`${p}.signingBonus.duration.years`]}
                                onChange={(v) => onChange((j) => ({ ...j, signingBonus: { ...j.signingBonus, duration: { ...j.signingBonus.duration, years: v } } }))} />
                            <NumberField label="and" path={`${p}.signingBonus.duration.months`} value={job.signingBonus.duration.months}
                                suffix="months" error={errors[`${p}.signingBonus.duration.months`]}
                                onChange={(v) => onChange((j) => ({ ...j, signingBonus: { ...j.signingBonus, duration: { ...j.signingBonus.duration, months: v } } }))} />
                        </div>
                    </Section>

                    <Section title="Stock awards" count={job.stocks.length ? String(job.stocks.length) : undefined}
                        action={<AddButton onClick={() => {
                            const prev = job.stocks[job.stocks.length - 1];
                            const start = prev ? addYears(prev.startDate, 1) : (job.startDate || todayIso());
                            setStocks([...job.stocks, {
                                name: `Stock award ${job.stocks.length + 1}`,
                                ticker: prev?.ticker ?? "",
                                shares: NaN,
                                startDate: start,
                                endDate: addYears(start, prev ? 5 : 4),
                            }]);
                        }}>Award</AddButton>}>
                        {job.stocks.length === 0 && <p className="empty">No stock awards. Add one to include RSUs.</p>}
                        <div className="stocks">
                            {job.stocks.map((stock, i) => {
                                const s = `${p}.stocks[${i}]`;
                                return (
                                    <div className="stock" key={i}>
                                        <div className="grid grid--stock-top">
                                            <TextField label="Award" path={`${s}.name`} value={stock.name}
                                                error={errors[`${s}.name`]}
                                                onChange={(v) => setStocks(replaceAt(job.stocks, i, { ...stock, name: v }))} />
                                            <TextField label="Ticker" path={`${s}.ticker`} value={stock.ticker} placeholder="MSFT"
                                                error={errors[`${s}.ticker`]} transform={(v) => v.toUpperCase()}
                                                onChange={(v) => setStocks(replaceAt(job.stocks, i, { ...stock, ticker: v }))} />
                                            <IconButton label={`Remove ${stock.name || "award"}`} icon={Icons.close} className="row__remove"
                                                onClick={() => setStocks(removeAt(job.stocks, i))} />
                                        </div>
                                        <div className="grid grid--3">
                                            <NumberField label="Shares" path={`${s}.shares`} value={stock.shares}
                                                grouping error={errors[`${s}.shares`]}
                                                onChange={(v) => setStocks(replaceAt(job.stocks, i, { ...stock, shares: v }))} />
                                            <TextField type="date" label="Vest start" path={`${s}.startDate`} value={stock.startDate}
                                                error={errors[`${s}.startDate`]}
                                                onChange={(v) => setStocks(replaceAt(job.stocks, i, { ...stock, startDate: v }))} />
                                            <TextField type="date" label="Vest end" path={`${s}.endDate`} value={stock.endDate}
                                                error={errors[`${s}.endDate`]}
                                                onChange={(v) => setStocks(replaceAt(job.stocks, i, { ...stock, endDate: v }))} />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </Section>
                </div>
            )}
        </article>
    );
}

/* ---------- full editor ---------- */

interface EditorProps {
    payload: RequestPayload;
    errors: Errors;
    expanded: boolean[];
    onToggle: (index: number) => void;
    onChange: Update<RequestPayload>;
    onAddJob: () => void;
    onRemoveJob: (index: number) => void;
    onDuplicateJob: (index: number) => void;
}

export default function Editor({ payload, errors, expanded, onToggle, onChange, onAddJob, onRemoveJob, onDuplicateJob }: EditorProps) {
    return (
        <div className="editor">
            <Settings misc={payload.misc} errors={errors}
                onChange={(fn) => onChange((p) => ({ ...p, misc: fn(p.misc) }))} />

            <section className="panel" aria-labelledby="jobs-title">
                <header className="panel__head">
                    <h2 id="jobs-title" className="panel__title">Jobs</h2>
                    <button type="button" className="btn btn--sm" onClick={onAddJob}>{Icons.plus}<span>Add job</span></button>
                </header>
                {errors.jobs && <p className="field__error">{errors.jobs}</p>}
                <div className="jobs">
                    {payload.jobs.map((job, i) => (
                        <JobCard key={i} job={job} index={i} errors={errors}
                            expanded={expanded[i] ?? false}
                            canRemove={payload.jobs.length > 1}
                            onToggle={() => onToggle(i)}
                            onChange={(fn) => onChange((p) => ({ ...p, jobs: replaceAt(p.jobs, i, fn(p.jobs[i])) }))}
                            onRemove={() => onRemoveJob(i)}
                            onDuplicate={() => onDuplicateJob(i)} />
                    ))}
                </div>
            </section>
        </div>
    );
}

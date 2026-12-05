import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import FileSaver from "file-saver";
import RequestPayload, { defaultRequestPayload, detectFormat, Job, parseRequestPayload, serializeRequestPayload } from "./RequestPayload";
import ResponsePayload from "./ResponsePayload";
import Editor from "./Editor";
import { fetchPlot, PlotError } from "./api";
import { Errors, fieldId, jobIndexOf, validatePayload } from "./validate";
import { IconButton, Icons } from "./fields";
import { formatMoney, formatMonth, plural, todayIso } from "./format";
import ErrorBoundary from "./ErrorBoundary";
import type { ChartTheme } from "./Chart";

const loadChart = () => import("./Chart");
const Chart = React.lazy(loadChart);

const DEBOUNCE_MS = 350;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

const LIGHT: ChartTheme = { ink: "#16181d", muted: "#6b7280", grid: "#e8e9ee", surface: "#ffffff", accent: "#d97706", dark: false };
const DARK: ChartTheme = { ink: "#f2f3f5", muted: "#9aa1ad", grid: "#2a2d35", surface: "#1a1c22", accent: "#f59e0b", dark: true };

/* ---------- small hooks ---------- */

function useDarkMode(): boolean {
    const query = "(prefers-color-scheme: dark)";
    const get = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
    const [dark, setDark] = useState(get);
    useEffect(() => {
        if (typeof window.matchMedia !== "function") {
            return;
        }
        const mql = window.matchMedia(query);
        const onChange = () => setDark(mql.matches);
        mql.addEventListener?.("change", onChange);
        return () => mql.removeEventListener?.("change", onChange);
    }, []);
    return dark;
}

/* ---------- toasts ---------- */

interface Toast {
    id: number;
    kind: "success" | "error" | "info";
    message: string;
    action?: { label: string; onClick: () => void };
}

function useToasts() {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const nextId = useRef(1);
    const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
    const push = useCallback((toast: Omit<Toast, "id">) => {
        const id = nextId.current++;
        setToasts((t) => [...t.slice(-3), { ...toast, id }]);
        // errors stay until dismissed so they can actually be read
        if (toast.kind !== "error") {
            setTimeout(() => dismiss(id), toast.action ? 8000 : 4000);
        }
    }, [dismiss]);
    return { toasts, push, dismiss };
}

function Toasts({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
    return (
        <div className="toasts" aria-live="polite">
            {toasts.map((t) => (
                <div key={t.id} className={`toast toast--${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
                    <span className="toast__icon">{t.kind === "error" ? Icons.alert : Icons.check}</span>
                    <span className="toast__msg">{t.message}</span>
                    {t.action && (
                        <button type="button" className="toast__action" onClick={() => { t.action?.onClick(); dismiss(t.id); }}>
                            {t.action.label}
                        </button>
                    )}
                    <IconButton label="Dismiss" icon={Icons.close} className="toast__close" onClick={() => dismiss(t.id)} />
                </div>
            ))}
        </div>
    );
}

/* ---------- chart panel ---------- */

interface PlotState {
    data?: ResponsePayload;
    /** payload the data/error belongs to */
    dataFor?: RequestPayload;
    error?: PlotError;
    errorFor?: RequestPayload;
    loading: boolean;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
    return (
        <div className="stat">
            <div className="stat__label">{label}</div>
            <div className="stat__value">{value}</div>
            {sub && <div className="stat__sub">{sub}</div>}
        </div>
    );
}

interface ChartPanelProps {
    plot: PlotState;
    payload: RequestPayload;
    clientErrors: Errors;
    theme: ChartTheme;
    onRetry: () => void;
    onFocusPath: (path: string) => void;
}

function describe(path: string, payload: RequestPayload): string {
    const i = jobIndexOf(path);
    if (i === null) {
        return path.startsWith("misc") ? "Chart settings" : "";
    }
    return payload.jobs[i]?.name.trim() || `Job ${i + 1}`;
}

function ChartPanel({ plot, payload, clientErrors, theme, onRetry, onFocusPath }: ChartPanelProps) {
    const issues = Object.entries(clientErrors);
    const blocked = issues.length > 0;
    const { data } = plot;
    const stale = Boolean(data) && plot.dataFor !== payload;
    const error = plot.error && plot.errorFor === payload ? plot.error : undefined;

    let status: { tone: string; text: string };
    if (blocked) {
        status = { tone: "warn", text: `Fix ${plural(issues.length, "issue")} to update` };
    } else if (plot.loading) {
        status = { tone: "busy", text: data ? "Updating…" : "Calculating…" };
    } else if (error) {
        status = { tone: "danger", text: "Couldn't update" };
    } else if (data && !stale) {
        status = { tone: "ok", text: "Up to date" };
    } else {
        status = { tone: "busy", text: "Waiting…" };
    }

    const total = data?.summary?.totalPay;
    const today = todayIso();

    return (
        <section className="panel chart" aria-labelledby="chart-title" aria-busy={plot.loading}>
            <header className="panel__head">
                <div>
                    <h2 id="chart-title" className="panel__title">Annual compensation</h2>
                    <p className="panel__sub">{formatMonth(payload.misc.startDate)} – {formatMonth(payload.misc.endDate)} · annualized, USD</p>
                </div>
                <span className={`pill pill--${status.tone}`}>
                    {status.tone === "busy" && <span className="spinner" aria-hidden="true" />}
                    {status.text}
                </span>
            </header>

            {total && (
                <div className={`stats${stale ? " is-stale" : ""}`}>
                    {total.current !== null
                        ? <Stat label="Today" value={formatMoney(total.current)} sub={formatMonth(today)} />
                        : <Stat label="Start" value={formatMoney(total.first)} sub={formatMonth(payload.misc.startDate)} />}
                    <Stat label="Peak" value={formatMoney(total.peak.value)} sub={formatMonth(total.peak.date)} />
                    <Stat label="End of range" value={formatMoney(total.last)} sub={formatMonth(payload.misc.endDate)} />
                </div>
            )}

            {blocked && (
                <div className="notice notice--warn">
                    <div className="notice__title">{Icons.alert}<span>The chart will update once these are fixed:</span></div>
                    <ul className="issue-list">
                        {issues.slice(0, 5).map(([path, message]) => (
                            <li key={path}>
                                <button type="button" className="link" onClick={() => onFocusPath(path)}>
                                    {describe(path, payload) && <strong>{describe(path, payload)}: </strong>}{message}
                                </button>
                            </li>
                        ))}
                        {issues.length > 5 && <li className="muted">and {issues.length - 5} more…</li>}
                    </ul>
                </div>
            )}

            {!blocked && error && (
                <div className="notice notice--danger" role="alert">
                    <div className="notice__title">{Icons.alert}<span>{error.message}</span></div>
                    {error.details.length > 0 && (
                        <ul className="issue-list">
                            {error.details.slice(0, 5).map((d) => (
                                <li key={d.path + d.message}>
                                    <button type="button" className="link" onClick={() => onFocusPath(d.path)}>
                                        {describe(d.path, payload) && <strong>{describe(d.path, payload)}: </strong>}{d.message}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {error.retryable && (
                        <button type="button" className="btn btn--sm" onClick={onRetry}>{Icons.reset}<span>Try again</span></button>
                    )}
                </div>
            )}

            <div className={`chart__area${stale || plot.loading ? " is-stale" : ""}`}>
                {plot.loading && <div className="progress" aria-hidden="true" />}
                {data ? (
                    <ErrorBoundary fallback={(reset) => (
                        <div className="chart__empty">
                            <p>The chart couldn't be drawn. This usually means the chart library failed to download.</p>
                            <button type="button" className="btn btn--sm" onClick={() => { reset(); window.location.reload(); }}>Reload page</button>
                        </div>
                    )}>
                        <Suspense fallback={<div className="skeleton" />}>
                            <Chart series={data.series} startDate={payload.misc.startDate} endDate={payload.misc.endDate} theme={theme} />
                        </Suspense>
                    </ErrorBoundary>
                ) : plot.loading || (!error && !blocked) ? (
                    <div className="skeleton"><span>Fetching stock prices and inflation data…</span></div>
                ) : (
                    <div className="chart__empty"><p>Your chart will appear here.</p></div>
                )}
            </div>

            {data && data.warnings.length > 0 && !stale && (
                <ul className="warnings">
                    {data.warnings.map((w) => <li key={w}>{Icons.alert}<span>{w}</span></li>)}
                </ul>
            )}
        </section>
    );
}

/* ---------- app ---------- */

function newJob(): Job {
    const start = todayIso();
    return {
        name: "",
        startDate: start,
        endDate: "",
        pay: [{ startDate: start, amount: NaN }],
        bonus: { default: 0.1, past: [] },
        signingBonus: { amount: 0, duration: { years: 1, months: 0 } },
        stocks: [],
    };
}

function App() {
    const [payload, setPayload] = useState<RequestPayload>(defaultRequestPayload);
    const [expanded, setExpanded] = useState<boolean[]>(() => defaultRequestPayload.jobs.map((_, i) => i === 0));
    const [dirty, setDirty] = useState(false);
    const [plot, setPlot] = useState<PlotState>({ loading: false });
    const [retryKey, setRetryKey] = useState(0);
    const [dragging, setDragging] = useState(false);
    const { toasts, push, dismiss } = useToasts();
    const fileInput = useRef<HTMLInputElement>(null);
    const immediateNextFetch = useRef(true);
    const dark = useDarkMode();

    // Start downloading the Plotly chunk immediately in parallel with the first API request
    useEffect(() => {
        void loadChart();
    }, []);

    const clientErrors = useMemo(() => validatePayload(payload), [payload]);
    const valid = Object.keys(clientErrors).length === 0;

    // server-side field errors (e.g. unknown ticker) are shown inline until the next edit
    const fieldErrors = useMemo<Errors>(() => {
        const merged: Errors = {};
        if (plot.error && plot.errorFor === payload) {
            for (const d of plot.error.details) {
                merged[d.path] = d.message;
            }
        }
        return { ...merged, ...clientErrors };
    }, [clientErrors, plot.error, plot.errorFor, payload]);

    /* fetch the chart whenever the (valid) payload settles */
    useEffect(() => {
        if (!valid) {
            return;
        }
        const controller = new AbortController();
        const delay = immediateNextFetch.current ? 0 : DEBOUNCE_MS;
        immediateNextFetch.current = false;
        const timer = setTimeout(() => {
            setPlot((p) => ({ ...p, loading: true }));
            fetchPlot(payload, controller.signal)
                .then((data) => setPlot({ data, dataFor: payload, loading: false }))
                .catch((err: unknown) => {
                    if (controller.signal.aborted) {
                        return;
                    }
                    const error = err instanceof PlotError
                        ? err
                        : new PlotError("server", "Something unexpected went wrong while loading the chart.");
                    setPlot((p) => ({ ...p, error, errorFor: payload, loading: false }));
                });
        }, delay);
        return () => {
            clearTimeout(timer);
            controller.abort();
            setPlot((p) => (p.loading ? { ...p, loading: false } : p));
        };
    }, [payload, valid, retryKey]);

    /* warn before throwing away unexported edits */
    useEffect(() => {
        if (!dirty) {
            return;
        }
        const handler = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = "";
        };
        window.addEventListener("beforeunload", handler);
        return () => window.removeEventListener("beforeunload", handler);
    }, [dirty]);

    const update = useCallback((fn: (p: RequestPayload) => RequestPayload) => {
        setPayload(fn);
        setDirty(true);
    }, []);

    const load = useCallback((next: RequestPayload) => {
        immediateNextFetch.current = true;
        setPayload(next);
        setExpanded(next.jobs.map((_, i) => i === 0));
        setDirty(false);
    }, []);

    const focusPath = useCallback((path: string) => {
        const job = jobIndexOf(path);
        if (job !== null) {
            setExpanded((e) => e.map((v, i) => (i === job ? true : v)));
        }
        // wait for the job card to render its fields
        requestAnimationFrame(() => requestAnimationFrame(() => {
            const el = document.getElementById(fieldId(path))
                ?? document.getElementById(`jobs[${job}]-body`);
            el?.scrollIntoView({ behavior: "smooth", block: "center" });
            if (el instanceof HTMLInputElement) {
                el.focus({ preventScroll: true });
            }
        }));
    }, []);

    /* import / export */

    const importFile = useCallback(async (file: File) => {
        if (file.size > MAX_IMPORT_BYTES) {
            push({ kind: "error", message: `"${file.name}" is too large to be a compensation file (max 2 MB).` });
            return;
        }
        let text: string;
        try {
            text = await file.text();
        } catch {
            push({ kind: "error", message: `Couldn't read "${file.name}". Try selecting it again.` });
            return;
        }
        try {
            const next = parseRequestPayload(text);
            if (next.jobs.length === 0) {
                throw new Error("The file doesn't contain any jobs.");
            }
            load(next);
            const issues = Object.keys(validatePayload(next)).length;
            const legacy = detectFormat(text) === "legacy";
            push({
                kind: issues ? "info" : "success",
                message: `Imported ${plural(next.jobs.length, "job")} from "${file.name}"`
                    + (legacy ? " (converted from the older single-job format)" : "")
                    + (issues ? `. ${plural(issues, "field")} need attention.` : "."),
            });
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            push({ kind: "error", message: `Couldn't import "${file.name}": ${detail}` });
        }
    }, [load, push]);

    const exportJson = () => {
        try {
            const blob = new Blob([serializeRequestPayload(payload)], { type: "application/json;charset=utf-8" });
            FileSaver.saveAs(blob, `total-compensation-${todayIso()}.json`);
            setDirty(false);
            push({
                kind: valid ? "success" : "info",
                message: valid ? "Exported your data as JSON." : "Exported, but some fields still have problems.",
            });
        } catch {
            push({ kind: "error", message: "Your browser blocked the download. Try “Copy JSON” instead." });
        }
    };

    const copyJson = async () => {
        try {
            await navigator.clipboard.writeText(serializeRequestPayload(payload));
            push({ kind: "success", message: "Copied JSON to the clipboard." });
        } catch {
            push({ kind: "error", message: "Couldn't access the clipboard. Use Export to download a file instead." });
        }
    };

    const resetToExample = () => {
        if (dirty && !window.confirm("Replace your current data with the example? Unexported changes will be lost.")) {
            return;
        }
        load(defaultRequestPayload);
        push({ kind: "info", message: "Loaded the example data." });
    };

    /* jobs */

    const addJob = () => {
        update((p) => ({ ...p, jobs: [...p.jobs, newJob()] }));
        setExpanded((e) => [...e.map(() => false), true]);
        requestAnimationFrame(() => requestAnimationFrame(() => {
            document.getElementById(fieldId(`jobs[${payload.jobs.length}].name`))?.focus();
        }));
    };

    const removeJob = (index: number) => {
        const removed = payload.jobs[index];
        const wasOpen = expanded[index] ?? false;
        update((p) => ({ ...p, jobs: p.jobs.filter((_, i) => i !== index) }));
        setExpanded((e) => e.filter((_, i) => i !== index));
        push({
            kind: "info",
            message: `Removed ${removed.name.trim() || "job"}.`,
            action: {
                label: "Undo",
                onClick: () => {
                    update((p) => ({ ...p, jobs: [...p.jobs.slice(0, index), removed, ...p.jobs.slice(index)] }));
                    setExpanded((e) => [...e.slice(0, index), wasOpen, ...e.slice(index)]);
                },
            },
        });
    };

    const duplicateJob = (index: number) => {
        const copy: Job = JSON.parse(JSON.stringify(payload.jobs[index]));
        copy.name = copy.name ? `${copy.name} (copy)` : "";
        update((p) => ({ ...p, jobs: [...p.jobs.slice(0, index + 1), copy, ...p.jobs.slice(index + 1)] }));
        setExpanded((e) => [...e.slice(0, index + 1).map(() => false), true, ...e.slice(index + 1).map(() => false)]);
    };

    /* drag & drop anywhere */

    const dragDepth = useRef(0);
    const onDragEnter = (e: React.DragEvent) => {
        if (Array.from(e.dataTransfer.types).includes("Files")) {
            dragDepth.current += 1;
            setDragging(true);
        }
    };
    const onDragLeave = () => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) {
            setDragging(false);
        }
    };
    const onDrop = (e: React.DragEvent) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        const file = e.dataTransfer.files[0];
        if (file) {
            void importFile(file);
        }
    };

    return (
        <div className="app" onDragEnter={onDragEnter} onDragLeave={onDragLeave}
            onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
            <header className="topbar">
                <div className="brand">
                    <span className="brand__mark" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 20h18M5 16l4-5 4 3 6-8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </span>
                    <div>
                        <h1 className="brand__title">Total Compensation</h1>
                        <p className="brand__sub">Base, bonuses and stock over time{jobCountLabel(payload)}</p>
                    </div>
                </div>
                <div className="topbar__actions">
                    {dirty && <span className="dirty" title="You have changes that haven't been exported">Unsaved changes</span>}
                    <input ref={fileInput} type="file" accept="application/json,.json" hidden
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (file) {
                                void importFile(file);
                            }
                        }} />
                    <button type="button" className="btn" onClick={() => fileInput.current?.click()}>{Icons.upload}<span>Import</span></button>
                    <button type="button" className="btn btn--primary" onClick={exportJson}>{Icons.download}<span>Export</span></button>
                    <IconButton label="Copy JSON" icon={Icons.clipboard} onClick={copyJson} />
                    <IconButton label="Reset to example" icon={Icons.reset} onClick={resetToExample} />
                </div>
            </header>

            <main className="layout">
                <div className="layout__chart">
                    <ChartPanel plot={plot} payload={payload} clientErrors={clientErrors} theme={dark ? DARK : LIGHT}
                        onRetry={() => { immediateNextFetch.current = true; setRetryKey((k) => k + 1); }} onFocusPath={focusPath} />
                </div>
                <div className="layout__editor">
                    <ErrorBoundary fallback={(reset) => (
                        <div className="panel notice notice--danger">
                            <div className="notice__title">{Icons.alert}<span>The editor hit an unexpected error.</span></div>
                            <p>Your data is still here. Export it to keep a copy, then try again.</p>
                            <div className="notice__actions">
                                <button type="button" className="btn btn--sm" onClick={exportJson}>Export JSON</button>
                                <button type="button" className="btn btn--sm" onClick={reset}>Try again</button>
                            </div>
                        </div>
                    )}>
                        <Editor payload={payload} errors={fieldErrors} expanded={expanded}
                            onToggle={(i) => setExpanded((e) => payload.jobs.map((_, j) => (j === i ? !e[j] : e[j] ?? false)))}
                            onChange={update} onAddJob={addJob} onRemoveJob={removeJob} onDuplicateJob={duplicateJob} />
                    </ErrorBoundary>
                </div>
            </main>

            <footer className="footer">
                <span>Stock prices from Yahoo Finance · inflation from BLS CPI · future values projected with your inflation rate.</span>
                <span>Drop a JSON file anywhere to import. <a href="https://github.com/tkreindler/total-compensation">Source on GitHub</a></span>
            </footer>

            {dragging && (
                <div className="dropzone" aria-hidden="true">
                    <div className="dropzone__inner">{Icons.upload}<span>Drop your compensation JSON to import</span></div>
                </div>
            )}

            <Toasts toasts={toasts} dismiss={dismiss} />
        </div>
    );
}

function jobCountLabel(payload: RequestPayload): string {
    const n = payload.jobs.length;
    return n > 1 ? ` · ${n} jobs` : "";
}

export default App;

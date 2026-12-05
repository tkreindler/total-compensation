import React, { useEffect, useState } from "react";
import { fieldId } from "./validate";

interface FieldProps {
    label: string;
    path: string;
    error?: string;
    hint?: React.ReactNode;
    className?: string;
    children: (props: { id: string; invalid: boolean; describedBy?: string }) => React.ReactNode;
}

/** Label + control + inline error/hint, wired up for screen readers. */
export function Field({ label, path, error, hint, className, children }: FieldProps) {
    const id = fieldId(path);
    const msgId = `${id}-msg`;
    return (
        <div className={`field${error ? " field--invalid" : ""}${className ? ` ${className}` : ""}`}>
            <label htmlFor={id} className="field__label">{label}</label>
            {children({ id, invalid: Boolean(error), describedBy: error || hint ? msgId : undefined })}
            {error ? (
                <p id={msgId} className="field__error" role="alert">{error}</p>
            ) : hint ? (
                <p id={msgId} className="field__hint">{hint}</p>
            ) : null}
        </div>
    );
}

interface TextFieldProps {
    label: string;
    path: string;
    value: string;
    onChange: (value: string) => void;
    error?: string;
    hint?: React.ReactNode;
    placeholder?: string;
    type?: "text" | "date";
    className?: string;
    transform?: (value: string) => string;
    min?: string;
    max?: string;
}

export function TextField({ label, path, value, onChange, error, hint, placeholder, type = "text", className, transform, min, max }: TextFieldProps) {
    return (
        <Field label={label} path={path} error={error} hint={hint} className={className}>
            {({ id, invalid, describedBy }) => (
                <input
                    id={id}
                    className="input"
                    type={type}
                    value={value}
                    placeholder={placeholder}
                    min={min}
                    max={max}
                    aria-invalid={invalid}
                    aria-describedby={describedBy}
                    spellCheck={false}
                    onChange={(e) => onChange(transform ? transform(e.target.value) : e.target.value)}
                />
            )}
        </Field>
    );
}

function round(value: number, digits = 6): number {
    const f = 10 ** digits;
    return Math.round(value * f) / f;
}

function parseNumber(text: string): number {
    const cleaned = text.replace(/[,\s$%]/g, "");
    return cleaned === "" ? NaN : Number(cleaned);
}

function sameNumber(a: number, b: number): boolean {
    return (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) < 1e-9;
}

interface NumberFieldProps {
    label: string;
    path: string;
    value: number;
    onChange: (value: number) => void;
    error?: string;
    hint?: React.ReactNode;
    /** Stored value = shown value / scale (e.g. scale 100 shows 0.18 as 18). */
    scale?: number;
    /** Value shown = stored * scale + offset (inflation 1.03 shows as 3 with scale 100, offset -100). */
    offset?: number;
    prefix?: string;
    suffix?: string;
    grouping?: boolean;
    placeholder?: string;
    className?: string;
}

/**
 * A text-backed numeric input: keeps the user's in-progress text (e.g. "18." or "")
 * instead of fighting them, and only reports parsed numbers upward (NaN when empty/invalid).
 */
export function NumberField({
    label, path, value, onChange, error, hint, scale = 1, offset = 0,
    prefix, suffix, grouping = false, placeholder, className,
}: NumberFieldProps) {
    const toDisplay = (v: number) => round(v * scale + offset);
    const format = (v: number) => {
        if (!Number.isFinite(v)) {
            return "";
        }
        const shown = toDisplay(v);
        return grouping ? shown.toLocaleString("en-US", { maximumFractionDigits: 6 }) : String(shown);
    };
    const fromText = (text: string) => {
        const n = parseNumber(text);
        return Number.isNaN(n) ? NaN : round((n - offset) / scale, 10);
    };

    const [text, setText] = useState(() => format(value));
    const [focused, setFocused] = useState(false);

    // follow outside changes (import, reset) without clobbering what the user is typing
    useEffect(() => {
        if (!sameNumber(fromText(text), value)) {
            setText(format(value));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value]);

    return (
        <Field label={label} path={path} error={error} hint={hint} className={className}>
            {({ id, invalid, describedBy }) => (
                <div className={`affix${focused ? " affix--focus" : ""}${invalid ? " affix--invalid" : ""}`}>
                    {prefix && <span className="affix__text" aria-hidden="true">{prefix}</span>}
                    <input
                        id={id}
                        className="affix__input"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        value={text}
                        placeholder={placeholder}
                        aria-invalid={invalid}
                        aria-describedby={describedBy}
                        onFocus={() => setFocused(true)}
                        onBlur={() => {
                            setFocused(false);
                            const n = fromText(text);
                            if (Number.isFinite(n)) {
                                setText(format(n));
                            }
                        }}
                        onChange={(e) => {
                            setText(e.target.value);
                            onChange(fromText(e.target.value));
                        }}
                    />
                    {suffix && <span className="affix__text" aria-hidden="true">{suffix}</span>}
                </div>
            )}
        </Field>
    );
}

interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    label: string;
    icon: React.ReactNode;
}

export function IconButton({ label, icon, className, ...rest }: IconButtonProps) {
    return (
        <button type="button" className={`icon-btn${className ? ` ${className}` : ""}`} aria-label={label} title={label} {...rest}>
            {icon}
        </button>
    );
}

const svg = (d: React.ReactNode) => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);

export const Icons = {
    plus: svg(<path d="M12 5v14M5 12h14" />),
    trash: svg(<><path d="M4 7h16" /><path d="M10 11v6M14 11v6" /><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" /><path d="M9 7V4h6v3" /></>),
    copy: svg(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>),
    chevron: svg(<path d="M6 9l6 6 6-6" />),
    upload: svg(<><path d="M12 15V3" /><path d="M7 8l5-5 5 5" /><path d="M5 21h14" /></>),
    download: svg(<><path d="M12 3v12" /><path d="M7 10l5 5 5-5" /><path d="M5 21h14" /></>),
    reset: svg(<><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></>),
    alert: svg(<><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" /></>),
    check: svg(<path d="M5 12l5 5L20 7" />),
    close: svg(<path d="M6 6l12 12M18 6L6 18" />),
    clipboard: svg(<><rect x="6" y="4" width="12" height="17" rx="2" /><path d="M9 4h6v3H9z" /></>),
};

"""
Request validation for the plot API.

Every problem found in a payload is reported as a ``{"path", "message"}`` pair,
where ``path`` is a dotted/indexed location such as ``jobs[0].stocks[1].ticker``.
The frontend uses the path to show the message next to the offending field.
"""

import re
from datetime import date

TICKER_PATTERN = re.compile(r"^[A-Za-z0-9.\-^=]{1,15}$")
ISO_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")

MAX_RANGE_YEARS = 80
MIN_INFLATION = 0.5
MAX_INFLATION = 2.0


class ApiError(Exception):
    """An error that maps directly onto a structured JSON error response."""

    def __init__(self, status: int, code: str, message: str, details: list | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or []

    def to_dict(self) -> dict:
        body = {"code": self.code, "message": self.message}
        if self.details:
            body["details"] = self.details
        return {"error": body}


class _Collector:
    def __init__(self):
        self.errors: list[dict] = []

    def add(self, path: str, message: str):
        self.errors.append({"path": path, "message": message})

    # --- primitive checks -------------------------------------------------

    def obj(self, value, path: str, label: str) -> dict | None:
        if not isinstance(value, dict):
            self.add(path, f"{label} must be an object.")
            return None
        return value

    def arr(self, value, path: str, label: str) -> list | None:
        if not isinstance(value, list):
            self.add(path, f"{label} must be a list.")
            return None
        return value

    def text(self, value, path: str, label: str, required: bool = True) -> str | None:
        if not isinstance(value, str):
            self.add(path, f"{label} must be text.")
            return None
        if required and not value.strip():
            self.add(path, f"{label} is required.")
            return None
        return value

    def number(self, value, path: str, label: str, minimum: float | None = None,
               maximum: float | None = None) -> float | None:
        # bool is a subclass of int in Python, but true/false are never valid amounts
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            self.add(path, f"{label} must be a number.")
            return None
        if minimum is not None and value < minimum:
            self.add(path, f"{label} must be at least {minimum:g}.")
            return None
        if maximum is not None and value > maximum:
            self.add(path, f"{label} must be at most {maximum:g}.")
            return None
        return value

    def iso_date(self, value, path: str, label: str, allow_empty: bool = False) -> date | None:
        if allow_empty and value == "":
            return None
        if not isinstance(value, str) or not value:
            self.add(path, f"{label} is required.")
            return None
        if not ISO_DATE_PATTERN.match(value):
            self.add(path, f"{label} must be a date in YYYY-MM-DD format (got \"{value}\").")
            return None
        try:
            return date.fromisoformat(value)
        except ValueError:
            self.add(path, f"{label} \"{value}\" is not a real calendar date.")
            return None


def validate_payload(data) -> list[dict]:
    """Return a list of validation errors; an empty list means the payload is usable."""
    c = _Collector()

    if not isinstance(data, dict):
        c.add("", "Request body must be a JSON object with \"jobs\" and \"misc\".")
        return c.errors

    misc = c.obj(data.get("misc"), "misc", "Settings (\"misc\")")
    if misc is not None:
        start = c.iso_date(misc.get("startDate"), "misc.startDate", "Chart start date")
        end = c.iso_date(misc.get("endDate"), "misc.endDate", "Chart end date")
        if start and end:
            if end <= start:
                c.add("misc.endDate", "Chart end date must be after the start date.")
            elif (end - start).days > MAX_RANGE_YEARS * 366:
                c.add("misc.endDate", f"Chart range can be at most {MAX_RANGE_YEARS} years.")
        c.number(misc.get("predictedInflation"), "misc.predictedInflation",
                 "Predicted inflation", MIN_INFLATION, MAX_INFLATION)

    jobs = c.arr(data.get("jobs"), "jobs", "Jobs")
    if jobs is not None:
        if not jobs:
            c.add("jobs", "Add at least one job.")
        for i, job in enumerate(jobs):
            _validate_job(c, job, f"jobs[{i}]")

    return c.errors


def _validate_job(c: _Collector, job, path: str):
    job = c.obj(job, path, "Each job")
    if job is None:
        return

    name = job.get("name")
    label = name.strip() if isinstance(name, str) and name.strip() else "Job"
    c.text(name, f"{path}.name", "Job name")

    start = c.iso_date(job.get("startDate"), f"{path}.startDate", f"{label} start date")
    end = c.iso_date(job.get("endDate", ""), f"{path}.endDate", f"{label} end date", allow_empty=True)
    if start and end and end < start:
        c.add(f"{path}.endDate", f"{label} end date must be on or after its start date.")

    pay = c.arr(job.get("pay"), f"{path}.pay", "Base pay history")
    for j, entry in enumerate(pay or []):
        p = f"{path}.pay[{j}]"
        entry = c.obj(entry, p, "Each base pay entry")
        if entry is None:
            continue
        c.iso_date(entry.get("startDate"), f"{p}.startDate", "Effective date")
        c.number(entry.get("amount"), f"{p}.amount", "Base salary", 0)

    bonus = c.obj(job.get("bonus"), f"{path}.bonus", "Annual bonus")
    if bonus is not None:
        c.number(bonus.get("default"), f"{path}.bonus.default", "Bonus target", 0, 10)
        past = c.arr(bonus.get("past"), f"{path}.bonus.past", "Past bonuses")
        for j, entry in enumerate(past or []):
            p = f"{path}.bonus.past[{j}]"
            entry = c.obj(entry, p, "Each past bonus")
            if entry is None:
                continue
            c.iso_date(entry.get("endDate"), f"{p}.endDate", "Bonus paid date")
            c.number(entry.get("amount"), f"{p}.amount", "Bonus amount", 0)

    signing = c.obj(job.get("signingBonus"), f"{path}.signingBonus", "Signing bonus")
    if signing is not None:
        c.number(signing.get("amount"), f"{path}.signingBonus.amount", "Signing bonus amount", 0)
        duration = c.obj(signing.get("duration"), f"{path}.signingBonus.duration", "Signing bonus duration")
        if duration is not None:
            for unit in ("years", "months", "days"):
                if unit in duration:
                    c.number(duration[unit], f"{path}.signingBonus.duration.{unit}",
                             f"Signing bonus {unit}", 0, 100)

    stocks = c.arr(job.get("stocks"), f"{path}.stocks", "Stock awards")
    for j, stock in enumerate(stocks or []):
        p = f"{path}.stocks[{j}]"
        stock = c.obj(stock, p, "Each stock award")
        if stock is None:
            continue
        c.text(stock.get("name"), f"{p}.name", "Award name")
        ticker = c.text(stock.get("ticker"), f"{p}.ticker", "Ticker")
        if ticker and not TICKER_PATTERN.match(ticker.strip()):
            c.add(f"{p}.ticker", f"\"{ticker}\" doesn't look like a stock ticker (e.g. MSFT, GOOGL).")
        c.number(stock.get("shares"), f"{p}.shares", "Shares", 0)
        s = c.iso_date(stock.get("startDate"), f"{p}.startDate", "Vesting start")
        e = c.iso_date(stock.get("endDate"), f"{p}.endDate", "Vesting end")
        if s and e and e <= s:
            c.add(f"{p}.endDate", "Vesting end must be after vesting start.")

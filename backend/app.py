# load environment variables first
from dotenv import load_dotenv
load_dotenv()

# Import Flask and render_template
from flask import Flask, Response, request
from werkzeug.exceptions import HTTPException
from flask_cors import cross_origin
from datetime import date, datetime, timedelta
from dateutil.relativedelta import relativedelta
import dateutil.parser as dparser
import os
import json
import pandas as pd
import math
import threading
import time
import traceback
from cpi import inflater
from stocks import price_tracker
from validation import ApiError, validate_payload

STATIC_ROOT = os.getenv('STATIC_ROOT')
DISABLE_INFLATION = os.getenv('DISABLE_INFLATION')
if DISABLE_INFLATION == None:
    DISABLE_INFLATION = False
else:
    DISABLE_INFLATION = DISABLE_INFLATION.lower() == "true"

CPI_CACHE_TTL_SECONDS = 86400  # 24 hours
cpi = None
_cpi_loaded_at = 0.0
_cpi_lock = threading.Lock()


def get_cpi_instance() -> inflater:
    global cpi, _cpi_loaded_at
    with _cpi_lock:
        now = time.monotonic()
        if cpi is None or (now - _cpi_loaded_at) >= CPI_CACHE_TTL_SECONDS:
            cpi = inflater()
            _cpi_loaded_at = now
        return cpi


def clear_cpi_cache() -> None:
    global cpi, _cpi_loaded_at
    with _cpi_lock:
        cpi = None
        _cpi_loaded_at = 0.0

# Create a Flask app instance, serving static assets
# Note: static_url_path="" means files in static_folder are served from root
# This allows /static/js/file.js to map to build/static/js/file.js
app = Flask(__name__, static_folder=STATIC_ROOT, static_url_path="")

# serve index.html as the root path
@app.route('/')
def root():
    return app.send_static_file('index.html')

API_PREFIX = "/api/"


def _json_response(body, status: int = 200, default=str) -> Response:
    return Response(json.dumps(body, default=default), status=status, mimetype="application/json")


def _iso_default(value):
    # v2 responses send plain YYYY-MM-DD dates rather than "YYYY-MM-DD 00:00:00"
    if isinstance(value, (pd.Timestamp, datetime, date)):
        return value.strftime("%Y-%m-%d")
    return str(value)


@app.errorhandler(ApiError)
def handle_api_error(err: ApiError):
    return _json_response(err.to_dict(), err.status)


@app.errorhandler(HTTPException)
def handle_http_error(err: HTTPException):
    if not request.path.startswith(API_PREFIX):
        return err
    code = (err.name or "error").lower().replace(" ", "_")
    return _json_response({"error": {"code": code, "message": err.description}}, err.code or 500)


@app.errorhandler(Exception)
def handle_unexpected_error(err: Exception):
    traceback.print_exc()
    return _json_response({"error": {
        "code": "internal_error",
        "message": "Something went wrong while calculating your compensation. "
                   "Please try again; if it keeps happening, check your inputs or file an issue.",
    }}, 500)


def read_payload():
    if not request.is_json:
        raise ApiError(415, "unsupported_media_type",
                       "Content-Type not supported! Send the compensation data as application/json.")
    data = request.get_json(silent=True)
    if data is None:
        raise ApiError(400, "invalid_json", "The request body is not valid JSON.")
    return data


def compute_plot(data) -> tuple[list, list[str]]:
    """Validate a payload and build every chart series. Returns (series, warnings)."""
    errors = validate_payload(data)
    if errors:
        noun = "problem" if len(errors) == 1 else "problems"
        raise ApiError(422, "invalid_payload",
                       f"Found {len(errors)} {noun} with the compensation data.", errors)

    series = []
    warnings = []
    predicted_inflation = data["misc"]["predictedInflation"]

    # Compute the earliest needed historical date per ticker across all jobs so
    # each ticker's history is fetched once over the union range.
    ticker_min_start: dict[str, date] = {}
    for job in data["jobs"]:
        job_dates = get_job_dates(job, data)
        for stock in job["stocks"]:
            ticker = stock["ticker"].strip().upper()
            stock_start = dparser.parse(stock["startDate"])
            stock_end = dparser.parse(stock["endDate"])
            active = [d for d in job_dates if stock_start <= d < stock_end]
            needed = active[0].date() if active else stock_start.date()
            prev = ticker_min_start.get(ticker)
            if prev is None or needed < prev:
                ticker_min_start[ticker] = needed

    trackers: dict[str, price_tracker] = {}

    for i, job in enumerate(data["jobs"]):
        series.append(getBaseSeries(job, data))
        series.append(getAnnualBonusSeries(job, data))
        series.append(getSigningBonusSeries(job, data))

        for j, stock in enumerate(job["stocks"]):
            ticker = stock["ticker"].strip().upper()
            tracker = trackers.get(ticker)
            if tracker is None:
                tracker = _get_price_tracker_checked(
                    ticker,
                    predicted_inflation,
                    ticker_min_start.get(ticker),
                    stock["name"],
                    f"jobs[{i}].stocks[{j}]",
                )
                trackers[ticker] = tracker
            series.append(get_stock_series_checked(stock, job, data, f"jobs[{i}].stocks[{j}]", tracker=tracker))

    totalPaySeries = getTotalPaySeries(data, serieses=series)
    series.append(totalPaySeries)

    if not DISABLE_INFLATION:
        try:
            series.append(getInflationAdjustedStartingPaySeries(data, totalPaySeries))
        except Exception as e:
            print("Skipping inflation line due to exception: \n%s" % str(e))
            warnings.append("The inflation-adjusted starting pay line is unavailable right now "
                            "(couldn't load CPI data). Everything else is up to date.")

    return series, warnings


def _get_price_tracker_checked(
    ticker: str,
    predicted_inflation: float,
    start_date: date | None,
    stock_name: str,
    path: str,
) -> price_tracker:
    try:
        return price_tracker(predicted_inflation, ticker, start_date=start_date)
    except ValueError as e:
        raise ApiError(422, "invalid_ticker",
                       f"Couldn't find stock prices for \"{ticker}\" ({stock_name}).",
                       [{"path": f"{path}.ticker", "message": str(e)}])
    except Exception as e:
        print("Market data lookup failed for %s: %s" % (ticker, e))
        raise ApiError(502, "market_data_unavailable",
                       f"Couldn't reach Yahoo Finance to price \"{ticker}\". "
                       "This is usually temporary, so try again in a minute.",
                       [{"path": f"{path}.ticker", "message": "Market data lookup failed."}])


def get_stock_series_checked(
    stock: dict,
    job: dict,
    data: dict,
    path: str,
    tracker: price_tracker | None = None,
) -> dict:
    """getStockSeries, translating ticker/market-data failures into clear API errors."""
    ticker = stock["ticker"].strip().upper()
    try:
        return getStockSeries({**stock, "ticker": ticker}, job, data, tracker=tracker)
    except ValueError as e:
        raise ApiError(422, "invalid_ticker",
                       f"Couldn't find stock prices for \"{ticker}\" ({stock['name']}).",
                       [{"path": f"{path}.ticker", "message": str(e)}])
    except Exception as e:
        print("Market data lookup failed for %s: %s" % (ticker, e))
        raise ApiError(502, "market_data_unavailable",
                       f"Couldn't reach Yahoo Finance to price \"{ticker}\". "
                       "This is usually temporary, so try again in a minute.",
                       [{"path": f"{path}.ticker", "message": "Market data lookup failed."}])


def build_summary(data: dict, series: list) -> dict:
    total = next(s for s in series if s["name"] == "Total Pay")
    points = list(zip(total["x"], total["y"]))
    summary = {
        "startDate": data["misc"]["startDate"],
        "endDate": data["misc"]["endDate"],
        "jobCount": len(data["jobs"]),
        "seriesCount": len(series),
        "totalPay": None,
    }
    if points:
        today = date.today()
        current = next(
            (y for x, y in points if x.year == today.year and x.month == today.month),
            None,
        )
        peak_x, peak_y = max(points, key=lambda p: p[1])
        summary["totalPay"] = {
            "first": points[0][1],
            "last": points[-1][1],
            "current": current,
            "peak": {"date": peak_x, "value": peak_y},
        }
    return summary


@app.route("/api/v1.0/plot/", methods=["POST"])
@cross_origin()
def api():
    """Original endpoint: returns a bare list of Plotly series."""
    series, _ = compute_plot(read_payload())
    return _json_response(series)


@app.route("/api/v2/plot", methods=["POST"])
@cross_origin()
def api_v2():
    """Returns {series, warnings, summary} with ISO dates."""
    data = read_payload()
    series, warnings = compute_plot(data)
    return _json_response({
        "series": series,
        "warnings": warnings,
        "summary": build_summary(data, series),
    }, default=_iso_default)


@app.route("/api/health", methods=["GET"])
def health():
    return _json_response({"status": "ok"})


def get_chart_dates(data: dict) -> list[pd.Timestamp]:
    """Canonical month-start grid for the plotted date range."""
    start_date = dparser.parse(data["misc"]["startDate"])
    end_date = dparser.parse(data["misc"]["endDate"])
    return list(pd.date_range(start=start_date, end=end_date, freq="MS"))


def get_job_dates(job: dict, data: dict) -> list[pd.Timestamp]:
    """
    Monthly chart dates during which a job is active.

    job.startDate is inclusive; an explicit job.endDate is exclusive on the
    month-start grid so:
    - endDate='2025-06-30' includes 2025-06-01 and stops before 2025-07-01
    - back-to-back jobs ending/starting on the 1st (e.g. 2025-06-01) do not double-count.
    An empty endDate means the job is ongoing through the end of the chart.
    """
    job_start = dparser.parse(job["startDate"])
    job_end = dparser.parse(job["endDate"]) if job["endDate"] else None
    return [
        d for d in get_chart_dates(data)
        if d >= job_start and (job_end is None or d < job_end)
    ]


def getTotalPaySeries(data: dict, serieses: list) -> dict:
    x = get_chart_dates(data)
    lookups = [dict(zip(other["x"], other["y"])) for other in serieses]
    y = [sum(lookup.get(dt, 0.0) for lookup in lookups) for dt in x]

    series = dict()
    series["name"] = "Total Pay"
    series["x"] = x
    series["y"] = y
    series["visible"] = "legendonly"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series


def getInflationAdjustedStartingPaySeries(data: dict, totalPaySeries: dict) -> dict:
    predictedInflation = data["misc"]["predictedInflation"]
    x = get_chart_dates(data)
    total_x = totalPaySeries.get("x", [])
    total_y = totalPaySeries.get("y", [])

    if not x or not total_y:
        return {
            "name": "Inflation Adjusted Starting Pay",
            "x": [],
            "y": [],
            "visible": "legendonly",
            "type": "scatter",
            "line": { "shape": "hv" },
        }

    # Anchor to the first month with positive total pay so charts that start
    # before the first job don't draw a flat $0 inflation line.
    anchor_idx = next((i for i, val in enumerate(total_y) if val > 0), 0)
    startingPay = total_y[anchor_idx]
    anchor_ts = total_x[anchor_idx] if anchor_idx < len(total_x) else x[0]
    anchor_date = anchor_ts.date() if isinstance(anchor_ts, (datetime, pd.Timestamp)) else anchor_ts

    active_x = [d for d in x if d.date() >= anchor_date]
    cpi = get_cpi_instance()
    y = [cpi.inflate(startingPay, anchor_date, d.date(), predictedInflation=predictedInflation) for d in active_x]

    series = dict()
    series["name"] = "Inflation Adjusted Starting Pay"
    series["x"] = active_x
    series["y"] = y
    series["visible"] = "legendonly"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series


def get_job_range(job: dict, data: dict) -> tuple[datetime, datetime]:
    """
    The window a job contributes pay over: from the day it started until the day
    it ended, clamped to the plotted date range. An empty end date means the job
    is still ongoing.
    """
    chartStart = dparser.parse(data["misc"]["startDate"])
    chartEnd = dparser.parse(data["misc"]["endDate"])

    startDate = max(dparser.parse(job["startDate"]), chartStart)
    endDate = dparser.parse(job["endDate"]) if job["endDate"] else chartEnd

    return startDate, min(endDate, chartEnd)


def getStockSeries(stock: dict, job: dict, data: dict, tracker: price_tracker | None = None) -> dict:
    predictedInflation = data["misc"]["predictedInflation"]
    ticker = stock["ticker"].strip().upper()

    startDate = dparser.parse(stock["startDate"])
    endDate = dparser.parse(stock["endDate"])
    numShares = stock["shares"]

    # The vesting rate always comes from the full grant schedule [startDate, endDate),
    # so leaving the job early or zooming the chart window never distorts the rate.
    schedule = list(pd.date_range(start=startDate, end=endDate, freq="MS", inclusive="left"))
    x = [d for d in get_job_dates(job, data) if startDate <= d < endDate]

    # Always obtain/validate the tracker so invalid tickers fail fast even if out of view.
    if tracker is None:
        fetch_start = x[0].date() if x else startDate.date()
        tracker = price_tracker(predictedInflation, ticker, start_date=fetch_start)

    if not schedule or not x:
        x = []
        y = []
    else:
        vest_factor = numShares * 12 / len(schedule)
        y = [tracker.get_price(d) * vest_factor for d in x]

    series = dict()
    series["name"] = stock["name"]
    series["x"] = x
    series["y"] = y
    series["stackgroup"] = "one"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series


def getSigningBonusSeries(job: dict, data: dict) -> dict:
    startDate = dparser.parse(job["startDate"])

    duration = relativedelta(
        years=job["signingBonus"]["duration"].get("years", 0),
        months=job["signingBonus"]["duration"].get("months", 0),
        days=job["signingBonus"]["duration"].get("days", 0),
    )
    bonusEnd = startDate + duration

    # Half-open [startDate, bonusEnd) ensures a 2-year bonus starting on the 1st
    # spans exactly 24 months (not 25). Rate comes from the full schedule and
    # payout stops with the job and is clamped to the chart window.
    schedule = list(pd.date_range(start=startDate, end=bonusEnd, freq="MS", inclusive="left"))
    x = [d for d in get_job_dates(job, data) if startDate <= d < bonusEnd]

    amount = job["signingBonus"]["amount"]
    if not schedule or not x:
        x = []
        y = []
    else:
        rate = amount * 12 / len(schedule)
        y = [rate for _ in x]

    series = dict()
    series["name"] = "%s Signing Bonus" % job["name"]
    series["x"] = x
    series["y"] = y
    series["stackgroup"] = "one"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series


def _parse_dt(value) -> datetime:
    if isinstance(value, datetime):
        return value
    return dparser.parse(value)


# Base pay switch statement, put promotions here as they come
def get_base_pay(date: datetime, sortedPay: list) -> float:
    for tup in sortedPay:
        startDate = _parse_dt(tup["startDate"])
        amount = tup["amount"]

        if date >= startDate:
            return amount

    return 0


def getBaseSeries(job: dict, data: dict) -> dict:
    x = get_job_dates(job, data)

    parsedPay = [
        {"startDate": _parse_dt(item["startDate"]), "amount": item["amount"]}
        for item in job["pay"]
    ]
    sortedPay = sorted(parsedPay, key=lambda item: item["startDate"], reverse=True)

    y = [get_base_pay(month, sortedPay=sortedPay) for month in x]

    series = dict()
    series["name"] = "%s Base Pay" % job["name"]
    series["x"] = x
    series["y"] = y
    series["stackgroup"] = "one"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series


def get_annual_bonus_pay(date: datetime, sortedPay: list, sortedBonuses: list, default: float) -> float:
    # Evaluate past bonuses in chronological order so consecutive or short-interval
    # bonuses never overlap or clobber an earlier bonus's period.
    bonuses = sorted(
        ((_parse_dt(tup["endDate"]), tup["amount"]) for tup in sortedBonuses),
        key=lambda pair: pair[0],
    )
    prev_end: datetime | None = None
    for endDate, amount in bonuses:
        window_start = endDate - relativedelta(years=1)
        if prev_end is not None and prev_end > window_start:
            window_start = prev_end
        if window_start < date <= endDate:
            return amount
        prev_end = endDate

    # future years (or uncovered periods) are predicted as a percent of base pay
    return get_base_pay(date=date, sortedPay=sortedPay) * default


def getAnnualBonusSeries(job: dict, data: dict) -> dict:
    x = get_job_dates(job, data)
    default = job["bonus"]["default"]

    parsedBonuses = [
        {"endDate": _parse_dt(item["endDate"]), "amount": item["amount"]}
        for item in job["bonus"]["past"]
    ]
    parsedPay = [
        {"startDate": _parse_dt(item["startDate"]), "amount": item["amount"]}
        for item in job["pay"]
    ]
    sortedPay = sorted(parsedPay, key=lambda item: item["startDate"], reverse=True)

    y = [get_annual_bonus_pay(month, sortedPay=sortedPay, sortedBonuses=parsedBonuses, default=default) for month in x]

    series = dict()
    series["name"] = "%s Annual Bonus" % job["name"]
    series["x"] = x
    series["y"] = y
    series["stackgroup"] = "one"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series


# Run the app in debug mode
if __name__ == "__main__":
    app.run(debug=True)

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

cpi = None

def get_cpi_instance() -> inflater:
    global cpi
    if cpi is None:
        cpi = inflater()
    return cpi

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

    for i, job in enumerate(data["jobs"]):
        series.append(getBaseSeries(job, data))
        series.append(getAnnualBonusSeries(job, data))
        series.append(getSigningBonusSeries(job, data))

        for j, stock in enumerate(job["stocks"]):
            series.append(get_stock_series_checked(stock, job, data, f"jobs[{i}].stocks[{j}]"))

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


def get_stock_series_checked(stock: dict, job: dict, data: dict, path: str) -> dict:
    """getStockSeries, translating ticker/market-data failures into clear API errors."""
    ticker = stock["ticker"].strip().upper()
    try:
        return getStockSeries({**stock, "ticker": ticker}, job, data)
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
        today = pd.Timestamp(date.today()).replace(day=1)
        current = next((y for x, y in points if x == today), None)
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


def getTotalPaySeries(data: dict, serieses: list) -> dict:
    startDate = dparser.parse(data["misc"]["startDate"])
    endDate = dparser.parse(data["misc"]["endDate"])

    x = [x for x in pd.date_range(
        start=startDate,
        end=endDate,
        freq="MS")]
    y = []
    for date in x:
        total = 0
        for other in serieses:
            try:
                i = other["x"].index(date)
                total += other["y"][i]
            except:
                pass
        y.append(total)

    series = dict()
    series["name"] = "Total Pay"
    series["x"] = x
    series["y"] = y
    series["visible"] = "legendonly"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series

def getInflationAdjustedStartingPaySeries(data: dict, totalPaySeries: dict) -> dict:
    startDate = dparser.parse(data["misc"]["startDate"])
    endDate = dparser.parse(data["misc"]["endDate"])

    predictedInflation = data["misc"]["predictedInflation"]

    x = [x for x in pd.date_range(
        start=startDate,
        end=endDate,
        freq="MS")]
    
    startingPay = totalPaySeries["y"][0]
    startDate = x[0].date()

    cpi = get_cpi_instance()

    y = [cpi.inflate(startingPay, startDate, date.date(), predictedInflation=predictedInflation) for date in x]

    series = dict()
    series["name"] = "Inflation Adjusted Starting Pay"
    series["x"] = x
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


def getStockSeries(stock: dict, job: dict, data: dict) -> dict:
    predictedInflation = data["misc"]["predictedInflation"]
    ticker = stock["ticker"]

    # object to track stock price live
    tracker = price_tracker(predictedInflation, ticker)

    startDate = dparser.parse(stock["startDate"])
    endDate = dparser.parse(stock["endDate"])

    numShares = stock["shares"]

    # the vesting rate always comes from the full grant schedule, so leaving the
    # job early forfeits the remainder instead of vesting it faster
    schedule = [x for x in pd.date_range(start=startDate, end=endDate, freq="MS")]

    _, jobEnd = get_job_range(job, data)
    endDate = min(endDate, jobEnd)

    x = [x for x in pd.date_range(start=startDate, end=endDate, freq="MS")]
    y = [numShares * tracker.get_price(date) * 12 / len(schedule) for date in x]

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

    # like stock, the payout rate comes from the full schedule and stops with the job
    schedule = [x for x in pd.date_range(start=startDate, end=startDate + duration, freq="MS")]

    _, jobEnd = get_job_range(job, data)
    endDate = min(startDate + duration, jobEnd)

    amount = job["signingBonus"]["amount"]

    x = [x for x in pd.date_range(
        start=startDate,
        end=endDate,
        freq="MS")]

    y = [ amount * 12 / len(schedule) for month in x]

    series = dict()
    series["name"] = "%s Signing Bonus" % job["name"]
    series["x"] = x
    series["y"] = y
    series["stackgroup"] = "one"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series

# Base pay switch statment, put promotions here as they come
def get_base_pay(date: datetime, sortedPay: list) -> float:

    for tup in sortedPay:
        startDate = dparser.parse(tup["startDate"])
        amount = tup["amount"]

        if date > startDate:
            return amount
        
    return 0

def getBaseSeries(job: dict, data: dict) -> dict:
    startDate, endDate = get_job_range(job, data)

    x = [x for x in pd.date_range(
        start=startDate,
        end=endDate,
        freq="MS")]

    sortedPay = sorted(job["pay"], key=lambda item: item["startDate"], reverse=True)

    y = [get_base_pay(month, sortedPay=sortedPay) for month in x]

    series = dict()
    series["name"] = "%s Base Pay" % job["name"]
    series["x"] = x
    series["y"] = y
    series["stackgroup"] = "one"
    series["type"] = "scatter"
    series["line"] = { "shape": "hv" }

    return series

# Base pay switch statment, put promotions here as they come
def get_annual_bonus_pay(date: datetime, sortedPay: list, sortedBonuses: list, default: float) -> float:

    for tup in sortedBonuses:
        endDate = dparser.parse(tup["endDate"])

        if date <= endDate and date > endDate - relativedelta(years=1):
            return tup["amount"]

    # future years are predicted as a percent of base pay
    return get_base_pay(date=date, sortedPay=sortedPay) * default

def getAnnualBonusSeries(job: dict, data: dict) -> dict:
    startDate, endDate = get_job_range(job, data)
    default = job["bonus"]["default"]

    x = [x for x in pd.date_range(
        start=startDate,
        end=endDate,
        freq="MS")]

    sortedBonuses = sorted(job["bonus"]["past"], key=lambda item: item["endDate"], reverse=True)

    sortedPay = sorted(job["pay"], key=lambda item: item["startDate"], reverse=True)

    y = [get_annual_bonus_pay(month, sortedPay=sortedPay, sortedBonuses=sortedBonuses, default=default) for month in x]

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

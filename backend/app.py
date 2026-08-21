# load environment variables first
from dotenv import load_dotenv
load_dotenv()

# Import Flask and render_template
from flask import Flask, request
from flask_cors import cross_origin
from datetime import datetime, timedelta
from dateutil.relativedelta import relativedelta
import dateutil.parser as dparser
import os
import json
import pandas as pd
import math
from cpi import inflater
from stocks import price_tracker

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

# Define the API endpoint that returns a JSON response
@app.route("/api/v1.0/plot/", methods=["POST"])
@cross_origin()
def api():
    content_type = request.headers.get("Content-Type")
    if content_type != "application/json":
        return "Content-Type not supported!"
    
    data = request.get_json()

    series = []

    for job in data["jobs"]:
        series.append(getBaseSeries(job, data))
        series.append(getAnnualBonusSeries(job, data))
        series.append(getSigningBonusSeries(job, data))

        for stock in job["stocks"]:
            series.append(getStockSeries(stock, job, data))

    totalPaySeries = getTotalPaySeries(data, serieses=series)
    series.append(totalPaySeries)

    try:
        if not(DISABLE_INFLATION):
            series.append(getInflationAdjustedStartingPaySeries(data, totalPaySeries))
    except Exception as e:
        print("Skipping inflation line due to exception: \n%s" % str(e))
    
    # get preloaded response json
    return json.dumps(series, default=str)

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

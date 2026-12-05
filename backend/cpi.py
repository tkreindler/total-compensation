import requests
from requests import Response
from datetime import date
import hashlib
import json
import math
import os
import threading

_api_url = "https://api.bls.gov/publicAPI/v1/timeseries/data/"
REQUEST_TIMEOUT_SECONDS = 10

# optional API key to use with the BLS for higher limits
BLS_API_KEY = os.getenv('BLS_API_KEY')

# optional directory for caching BLS responses, mostly useful for development
# where the daily request quota is easy to exhaust. Caching is off unless set.
BLS_CACHE_DIR = os.getenv('BLS_CACHE_DIR')

class inflater:
    """
    A class for easily price adjusting values according the the BLS CPI
    values for different years.

    Was created as a far more lightweight alternative to https://pypi.org/project/cpi/.

    Sacrifices a little bit of speed upon initial execution for much lower memory usage
    and a far faster initialization time.
    """
    def __init__(self, seriesId: str = 'CUUR0000SA0L1E'):
        """
        Create an instance of inflater

        Parameters:
        seriesId (str):
        The identifier of the BLS CPI series to use
        CUUR0000SA0L1E is the default CPI-U but there are literally hundreds to choose from
        See https://www.bls.gov/help/hlpforma.htm
        """

        self.seriesId: str = seriesId
        self._lock = threading.Lock()

        # a dictionary of year -> array of cpi values by month
        self.cpi_data: dict[int, list[float | None]] = {}

        # get data on the latest year/month so we can use it for calculating predictedInflation
        request_data = { 'seriesid': [ self.seriesId ] }
        if BLS_API_KEY != None:
            request_data["registrationKey"] = BLS_API_KEY

        series = self._fetch_series(request_data)

        # Find the first monthly entry (M01..M12) with a valid value (not '-')
        monthly = [
            x for x in series
            if isinstance(x.get("period"), str)
            and x["period"].startswith("M")
            and 1 <= int(x["period"][1:]) <= 12
        ]
        latest_entry = next((x for x in monthly if x["value"] != '-'), (monthly or series)[0])
        
        self.latest_year = int(latest_entry["year"])
        self.latest_month = int(latest_entry["period"][1:])
        self.latest_value = float(latest_entry["value"])
        
        self._consume_series(series)


    def _fetch_series(self, request_data: dict) -> list[dict[str, str]]:
        """
        Sends a request to the BLS API and returns the processed series.

        If BLS_CACHE_DIR is set the series is read from / written to disk so repeated
        runs don't consume the daily BLS request quota.
        """

        if BLS_CACHE_DIR:
            path = self._cache_path(request_data)
            if os.path.exists(path):
                with open(path) as f:
                    return json.load(f)

        response = requests.post(_api_url, json = request_data, timeout=REQUEST_TIMEOUT_SECONDS)

        series = self._process_bls_response(response)
        if BLS_CACHE_DIR:
            os.makedirs(BLS_CACHE_DIR, exist_ok=True)
            with open(path, "w") as f:
                json.dump(series, f)

        return series


    def _cache_path(self, request_data: dict) -> str:
        key = hashlib.sha256(json.dumps(request_data, sort_keys=True, default=str).encode()).hexdigest()
        return os.path.join(BLS_CACHE_DIR, "bls-%s.json" % key)


    def get_cpi_value(self, date: date, predictedInflation: float | None = None) -> float:
        """
        Get the CSI value from the BLS api for a specific date.
        Note that the accuracy is only monthly so the days on
        the date value are ignored.

        Parameters:
        date (date):
        The date to get the CPI value of (monthly accuracy).

        predictedInflation (float | None):
        The predicted inflation to use for future calculations.
        If "None" will throw on future calculations.
        If 1.03 will assume 3% yearly inflation for all future dates without CPI data.

        Returns:
        The value from the API in float form.
        """

        if date.year > self.latest_year or (date.year == self.latest_year and date.month > self.latest_month):
            return self._get_predicted_cpi_value(date, predictedInflation)

        with self._lock:
            if date.year not in self.cpi_data:
                self._load_data_from_api(date.year)

            val: float | None = self.cpi_data[date.year][date.month - 1]

        if val == None:
            # If we have a null value in the historical data (e.g., BLS hasn't released it yet),
            # fall back to predicted inflation
            return self._get_predicted_cpi_value(date, predictedInflation)

        return val
            
            
    def _load_data_from_api(self, year: int):
        # get the ten year span (inclusive) surrounding this year to minimize API requests
        minYear = year - 4
        maxYear = year + 5

        request_data = {
            'seriesid': [
                self.seriesId
            ],
            'startyear': minYear,
            'endyear': maxYear
        }
        if BLS_API_KEY != None:
            request_data["registrationKey"] = BLS_API_KEY

        series = self._fetch_series(request_data)
        self._consume_series(series)

        if year not in self.cpi_data:
            raise Exception("CPI data for year %d still not found after requesting from the BLS API." % year)


    def _get_predicted_cpi_value(self, date: date, predictedInflation: float | None) -> float:
        """
        If predictedInflation == None just throw - predicted inflation isn't enabled.

        If it is enabled simply plug the values into the continuously compounding interest
        forumula and plug out an answer using the predicted inflation rate from the last month
        that we know about.

        Returns the cpi value in float form.
        """

        if predictedInflation == None:
            raise Exception("Predicting future inflation is not enabled. Can't process date %s. \
Set a predictedInflation value in the constructor if you want this functionality." % str(date))
        if predictedInflation < 0.5:
            raise Exception("""
Predicted inflation value cannot be less than 0.5.
Baseline is at 1, anything less than 1 would be deflation.
For example, if you want 3 percent inflation use 1.03.

Did you mean to add 1 from the value you used?
""")
        
        monthsDifference = (date.year - self.latest_year) * 12 + date.month - self.latest_month
        yearsDifference = monthsDifference / 12
        r = predictedInflation - 1

        multiplier = math.e ** (r * yearsDifference)
        val = self.latest_value * multiplier
        return val


    def inflate(self, value: float, startDate: date, endDate: date, predictedInflation: float | None = None) -> float:
        """
        Inflate a value (price) from the startDate and get its equivelant price
        at the endDate using CPI numbers from the BLS API.

        Parameters:
        value (float):
        The value (price) at the startDate to adjust.

        startDate (date):
        The start date the value parameter is assumed to be from.

        endDate (date):
        The end date to adjust the price of value to.

        predictedInflation (float | None):
        The predicted inflation to use for future calculations.
        If "None" will throw on future calculations.
        If 1.03 will assume 3% yearly inflation for all future dates without CPI data.
        
        Returns:
        The corresponding inflated value at the endDate.

        """
        
        startCpiVal = self.get_cpi_value(startDate, predictedInflation=predictedInflation)
        endCpiVal = self.get_cpi_value(endDate, predictedInflation=predictedInflation)

        return value * endCpiVal / startCpiVal


    def _process_bls_response(self, response: Response) -> list[dict[str, str]]:
        """
        Takes a response object from the BLS API and does some standard assertions
        and data processing.

        Returns the json decoded data from response.Results.series[0].data. Assumes a single
        series will be returned which should always be the case for this application.
        """

        if (response.status_code // 100 != 2):
            raise Exception("BLS API returned unexpected status code %d with response %s" % (response.status_code, response.text))

        json: dict = response.json()

        if (json["status"] != "REQUEST_SUCCEEDED"):
            raise Exception("BLS API returned unexpected response")
        
        numSeries = len(json["Results"]["series"])
        if (numSeries != 1):
            raise Exception("BLS API returned unexpected number of series %d" % numSeries)

        series = json["Results"]["series"][0]["data"]

        return series


    def _consume_series(self, series: list[dict[str, str]]) -> None:
        """
        Consumes a certain year from a series. The series should be the value
        processed by _process_bls_response after sending a request to the
        BLS API and getting a response back.

        By "consuming" it we mean the data is formatted and added to self.cpi_data
        in the appropriate manner.
        """
        years = {int(x["year"]) for x in series}

        for year in years:
            series_for_year = [x for x in series if int(x["year"]) == year]

            latest_year_data = [None for _ in range(12)]

            for x in series_for_year:
                period = x.get("period", "")
                if not isinstance(period, str) or not period.startswith("M"):
                    continue
                month = int(period[1:])
                if month < 1 or month > 12:
                    continue
                # Skip entries with missing data (represented as '-')
                if x["value"] == '-':
                    continue
                value = float(x["value"])

                latest_year_data[month - 1] = value
            
            self.cpi_data[year] = latest_year_data

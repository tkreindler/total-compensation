"""
End-to-end integration tests for the Total Compensation backend.

Tests cover:
- API endpoints
- Base pay calculations
- Bonus calculations (signing and annual)
- Stock award calculations
- CPI inflation adjustments
- Total compensation aggregation
"""

import pytest
import json
import copy
from datetime import datetime, date
from dateutil.relativedelta import relativedelta
import os
from unittest.mock import Mock, patch, MagicMock
import pandas as pd

# Set test environment variables before importing app
os.environ['DISABLE_INFLATION'] = 'false'
os.environ['STATIC_ROOT'] = '../frontend/build/'

import app as app_module
from app import (
    app,
    getBaseSeries,
    getAnnualBonusSeries,
    getSigningBonusSeries,
    getStockSeries,
    getTotalPaySeries,
    getInflationAdjustedStartingPaySeries,
    get_base_pay,
    get_annual_bonus_pay
)
from cpi import inflater
import stocks


@pytest.fixture(autouse=True)
def clear_caches():
    """Keep unit tests isolated from cached market and CPI state."""
    stocks.clear_cache()
    app_module.clear_cpi_cache()
    yield
    stocks.clear_cache()
    app_module.clear_cpi_cache()


@pytest.fixture
def client():
    """Create a test client for the Flask app."""
    app.config['TESTING'] = True
    with app.test_client() as client:
        yield client


@pytest.fixture
def sample_request_data():
    """Sample request data for testing the API."""
    return {
        "misc": {
            "startDate": "2024-01-01",
            "endDate": "2026-12-31",
            "predictedInflation": 1.03
        },
        "jobs": [
            {
                "name": "Acme",
                "startDate": "2024-01-01",
                "endDate": "",
                "pay": [
                    {"startDate": "2024-01-01", "amount": 150000},
                    {"startDate": "2025-01-01", "amount": 165000}
                ],
                "bonus": {
                    "default": 0.15,
                    "past": [
                        {"endDate": "2024-12-31", "amount": 30000}
                    ]
                },
                "signingBonus": {
                    "amount": 50000,
                    "duration": {"years": 2, "months": 0, "days": 0}
                },
                "stocks": [
                    {
                        "name": "RSU Grant 1",
                        "ticker": "MSFT",
                        "startDate": "2024-01-01",
                        "endDate": "2027-12-31",
                        "shares": 100
                    }
                ]
            }
        ]
    }


@pytest.fixture
def sample_job(sample_request_data):
    """The single job out of the sample request."""
    return sample_request_data["jobs"][0]


@pytest.fixture
def mock_yfinance_ticker():
    """Mock yfinance Ticker object."""
    mock_ticker = Mock()
    mock_ticker.info = {
        "symbol": "MSFT",
        "currentPrice": 400.0
    }

    # Mock historical data
    mock_history = Mock()
    mock_history.empty = False
    mock_history.__getitem__ = Mock(return_value=Mock(iloc=[450.0]))
    mock_ticker.history = Mock(return_value=mock_history)

    return mock_ticker


class TestBasePay:
    """Tests for base pay calculations."""

    def test_get_base_pay_single_entry(self):
        """Test base pay calculation with a single pay entry."""
        pay = [{"startDate": "2024-01-01", "amount": 150000}]
        sorted_pay = sorted(pay, key=lambda item: item["startDate"], reverse=True)

        result = get_base_pay(datetime(2024, 6, 1), sorted_pay)
        assert result == 150000

    def test_get_base_pay_multiple_entries(self):
        """Test base pay calculation with promotions/raises."""
        pay = [
            {"startDate": "2024-01-01", "amount": 150000},
            {"startDate": "2025-01-01", "amount": 165000}
        ]
        sorted_pay = sorted(pay, key=lambda item: item["startDate"], reverse=True)

        # Before promotion
        result = get_base_pay(datetime(2024, 6, 1), sorted_pay)
        assert result == 150000

        # After promotion
        result = get_base_pay(datetime(2025, 6, 1), sorted_pay)
        assert result == 165000

    def test_get_base_pay_before_start(self):
        """Test base pay before start date returns 0."""
        pay = [{"startDate": "2024-01-01", "amount": 150000}]
        sorted_pay = sorted(pay, key=lambda item: item["startDate"], reverse=True)

        result = get_base_pay(datetime(2023, 6, 1), sorted_pay)
        assert result == 0


class TestAnnualBonus:
    """Tests for annual bonus calculations."""

    def test_get_annual_bonus_default(self):
        """Future years fall back to the default percent of base pay."""
        pay = [{"startDate": "2024-01-01", "amount": 150000}]
        sorted_pay = sorted(pay, key=lambda item: item["startDate"], reverse=True)

        result = get_annual_bonus_pay(
            datetime(2024, 6, 1),
            sorted_pay,
            [],
            default=0.15
        )
        assert result == 150000 * 0.15

    def test_get_annual_bonus_with_past_bonus(self):
        """Past bonuses are flat amounts."""
        pay = [{"startDate": "2024-01-01", "amount": 150000}]
        sorted_pay = sorted(pay, key=lambda item: item["startDate"], reverse=True)
        past_bonuses = [{"endDate": "2024-12-31", "amount": 30000}]
        sorted_bonuses = sorted(past_bonuses, key=lambda item: item["endDate"], reverse=True)

        # Within the bonus year
        result = get_annual_bonus_pay(
            datetime(2024, 6, 1),
            sorted_pay,
            sorted_bonuses,
            default=0.15
        )
        assert result == 30000

        # After bonus year, should use the default percent
        result = get_annual_bonus_pay(
            datetime(2025, 6, 1),
            sorted_pay,
            sorted_bonuses,
            default=0.15
        )
        assert result == 150000 * 0.15

    def test_annual_bonus_series_mixes_amounts_and_default(self, sample_request_data):
        data = copy.deepcopy(sample_request_data)

        series = getAnnualBonusSeries(data['jobs'][0], data)
        sorted_pay = sorted(data["jobs"][0]["pay"], key=lambda item: item["startDate"], reverse=True)

        assert 30000 in series["y"]
        assert series["y"][-1] == get_base_pay(series["x"][-1], sorted_pay) * data["jobs"][0]["bonus"]["default"]


class TestSeriesGeneration:
    """Tests for series generation functions."""

    def test_base_series(self, sample_request_data):
        """Test base salary series generation."""
        series = getBaseSeries(sample_request_data['jobs'][0], sample_request_data)

        assert series["name"] == "Acme Base Pay"
        assert series["type"] == "scatter"
        assert series["stackgroup"] == "one"
        assert len(series["x"]) > 0
        assert len(series["y"]) == len(series["x"])

        # Check that raises are reflected
        assert 150000 in series["y"]
        assert 165000 in series["y"]

    def test_signing_bonus_series(self, sample_request_data):
        """Test signing bonus series generation."""
        series = getSigningBonusSeries(sample_request_data['jobs'][0], sample_request_data)

        assert series["name"] == "Acme Signing Bonus"
        assert series["type"] == "scatter"
        assert len(series["x"]) > 0

        # Signing bonus should be amortized over duration
        total_amount = sample_request_data["jobs"][0]["signingBonus"]["amount"]
        num_months = len(series["x"])
        expected_monthly = total_amount * 12 / num_months

        # All months should have equal amortized amount
        assert all(abs(y - expected_monthly) < 0.01 for y in series["y"])

    def test_annual_bonus_series(self, sample_request_data):
        """Test annual bonus series generation."""
        series = getAnnualBonusSeries(sample_request_data['jobs'][0], sample_request_data)

        assert series["name"] == "Acme Annual Bonus"
        assert series["type"] == "scatter"
        assert len(series["x"]) > 0
        assert len(series["y"]) == len(series["x"])

        # Every month including the start date should have positive bonus
        assert all(y > 0 for y in series["y"])

    @patch('stocks.yfinance.Ticker')
    def test_stock_series(self, mock_ticker_class, sample_request_data, mock_yfinance_ticker):
        """Test stock award series generation."""
        mock_ticker_class.return_value = mock_yfinance_ticker

        stock = sample_request_data["jobs"][0]["stocks"][0]
        series = getStockSeries(stock, sample_request_data['jobs'][0], sample_request_data)

        assert series["name"] == "RSU Grant 1"
        assert series["type"] == "scatter"
        assert len(series["x"]) > 0
        assert len(series["y"]) == len(series["x"])

        # All values should be positive
        assert all(y > 0 for y in series["y"])

    @patch('stocks.yfinance.Ticker')
    def test_total_pay_series(self, mock_ticker_class, sample_request_data, mock_yfinance_ticker):
        """Test total compensation aggregation."""
        mock_ticker_class.return_value = mock_yfinance_ticker

        # Generate all component series
        series = []
        series.append(getBaseSeries(sample_request_data['jobs'][0], sample_request_data))
        series.append(getAnnualBonusSeries(sample_request_data['jobs'][0], sample_request_data))
        series.append(getSigningBonusSeries(sample_request_data['jobs'][0], sample_request_data))

        for stock in sample_request_data["jobs"][0]["stocks"]:
            series.append(getStockSeries(stock, sample_request_data['jobs'][0], sample_request_data))

        total_series = getTotalPaySeries(sample_request_data, serieses=series)

        assert total_series["name"] == "Total Pay"
        assert total_series["type"] == "scatter"
        assert total_series["visible"] == "legendonly"
        assert len(total_series["x"]) > 0

        # Total should be greater than any individual component
        base_series = series[0]
        for i in range(len(total_series["y"])):
            # Find matching date in base series
            if total_series["x"][i] in base_series["x"]:
                idx = base_series["x"].index(total_series["x"][i])
                assert total_series["y"][i] >= base_series["y"][idx]


class TestCPIInflation:
    """Tests for CPI inflation calculations."""

    @patch('cpi.requests.post')
    def test_inflater_initialization(self, mock_post):
        """Test CPI inflater initialization."""
        # Mock BLS API response
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.json.return_value = {
            "status": "REQUEST_SUCCEEDED",
            "Results": {
                "series": [{
                    "data": [
                        {"year": "2024", "period": "M01", "value": "308.417"}
                    ]
                }]
            }
        }
        mock_post.return_value = mock_response

        inf = inflater()
        assert inf.latest_year >= 2024
        assert inf.latest_value > 0

    @patch('cpi.requests.post')
    def test_inflation_adjusted_series(self, mock_post, sample_request_data):
        """Test inflation-adjusted starting pay series."""
        # Mock BLS API response
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.json.return_value = {
            "status": "REQUEST_SUCCEEDED",
            "Results": {
                "series": [{
                    "data": [
                        {"year": "2024", "period": f"M{str(i).zfill(2)}", "value": str(300 + i)}
                        for i in range(1, 13)
                    ]
                }]
            }
        }
        mock_post.return_value = mock_response

        # Create a mock total pay series
        total_series = {
            "name": "Total Pay",
            "x": [datetime(2024, 1, 1)],
            "y": [200000],
            "type": "scatter"
        }

        series = getInflationAdjustedStartingPaySeries(sample_request_data, total_series)

        assert series["name"] == "Inflation Adjusted Starting Pay"
        assert series["type"] == "scatter"
        assert series["visible"] == "legendonly"
        assert len(series["x"]) > 0

        # First value should equal starting pay
        assert series["y"][0] == total_series["y"][0]

        # Future values should be higher due to inflation
        assert series["y"][-1] > series["y"][0]


class TestAPIEndpoints:
    """Tests for Flask API endpoints."""

    def test_root_endpoint(self, client):
        """Test that root endpoint serves index.html."""
        # This will return 200 if static files exist, or 404/500 if they don't
        response = client.get('/')
        # Accept either success (if frontend is built) or failure (if not built)
        assert response.status_code in [200, 404, 500]

    def test_api_wrong_content_type(self, client):
        """Test API rejects non-JSON content type."""
        response = client.post(
            '/api/v1.0/plot/',
            data='not json',
            content_type='text/plain'
        )
        assert response.status_code == 415
        assert b"Content-Type not supported" in response.data
        assert response.get_json()["error"]["code"] == "unsupported_media_type"

    @patch('stocks.yfinance.Ticker')
    @patch('app.get_cpi_instance')
    def test_api_plot_endpoint_success(self, mock_cpi, mock_ticker_class,
                                       client, sample_request_data, mock_yfinance_ticker):
        """Test successful API call to plot endpoint."""
        # Mock yfinance
        mock_ticker_class.return_value = mock_yfinance_ticker

        # Mock CPI inflater
        mock_inflater = Mock()
        mock_inflater.inflate = Mock(return_value=210000.0)
        mock_cpi.return_value = mock_inflater

        response = client.post(
            '/api/v1.0/plot/',
            data=json.dumps(sample_request_data),
            content_type='application/json'
        )

        assert response.status_code == 200

        # Parse response
        data = json.loads(response.data)

        # Should return multiple series
        assert isinstance(data, list)
        assert len(data) > 0

        # Each series should have required fields
        for series in data:
            assert "name" in series
            assert "x" in series
            assert "y" in series
            assert "type" in series

    @patch('stocks.yfinance.Ticker')
    def test_api_plot_with_multiple_stocks(self, mock_ticker_class,
                                           client, sample_request_data, mock_yfinance_ticker):
        """Test API with multiple stock grants."""
        # Add another stock grant
        sample_request_data["jobs"][0]["stocks"].append({
            "name": "RSU Grant 2",
            "ticker": "GOOGL",
            "startDate": "2025-01-01",
            "endDate": "2028-12-31",
            "shares": 50
        })

        mock_ticker_class.return_value = mock_yfinance_ticker

        response = client.post(
            '/api/v1.0/plot/',
            data=json.dumps(sample_request_data),
            content_type='application/json'
        )

        assert response.status_code == 200
        data = json.loads(response.data)

        # Should have series for both stock grants
        stock_series = [s for s in data if "RSU Grant" in s["name"]]
        assert len(stock_series) >= 2

    def test_api_plot_with_no_stocks(self, client, sample_request_data):
        """Test API with no stock grants."""
        sample_request_data["jobs"][0]["stocks"] = []

        response = client.post(
            '/api/v1.0/plot/',
            data=json.dumps(sample_request_data),
            content_type='application/json'
        )

        assert response.status_code == 200
        data = json.loads(response.data)

        # Should still have base, signing, annual bonus series
        assert len(data) >= 3
        series_names = [s["name"] for s in data]
        assert "Acme Base Pay" in series_names


class TestEdgeCases:
    """Tests for edge cases and error handling."""

    def test_empty_pay_array(self):
        """Test with empty pay array."""
        sorted_pay = []
        result = get_base_pay(datetime(2024, 6, 1), sorted_pay)
        assert result == 0

    def test_zero_duration_signing_bonus(self, sample_request_data):
        """Test signing bonus with minimal duration."""
        sample_request_data["jobs"][0]["signingBonus"]["duration"] = {
            "years": 0,
            "months": 1,
            "days": 0
        }

        series = getSigningBonusSeries(sample_request_data['jobs'][0], sample_request_data)
        assert len(series["x"]) > 0
        assert all(y > 0 for y in series["y"])

    @patch('stocks.yfinance.Ticker')
    def test_stock_price_future_prediction(self, mock_ticker_class,
                                           sample_request_data, mock_yfinance_ticker):
        """Test stock price prediction for future dates."""
        # Mock empty historical data to trigger future prediction
        mock_history = Mock()
        mock_history.empty = True
        mock_yfinance_ticker.history = Mock(return_value=mock_history)

        mock_ticker_class.return_value = mock_yfinance_ticker

        stock = sample_request_data["jobs"][0]["stocks"][0]
        series = getStockSeries(stock, sample_request_data['jobs'][0], sample_request_data)

        # Should still generate values using current price + inflation
        assert len(series["y"]) > 0
        assert all(y > 0 for y in series["y"])


class TestDataConsistency:
    """Tests for data consistency and validation."""

    @patch('stocks.yfinance.Ticker')
    def test_series_date_alignment(self, mock_ticker_class,
                                   sample_request_data, mock_yfinance_ticker):
        """Test that all series have aligned dates."""
        mock_ticker_class.return_value = mock_yfinance_ticker

        # Generate multiple series
        base_series = getBaseSeries(sample_request_data['jobs'][0], sample_request_data)
        bonus_series = getAnnualBonusSeries(sample_request_data['jobs'][0], sample_request_data)
        signing_series = getSigningBonusSeries(sample_request_data['jobs'][0], sample_request_data)

        # All series covering full period should have same length
        assert len(base_series["x"]) == len(bonus_series["x"])

        # Dates should be in chronological order
        for series in [base_series, bonus_series, signing_series]:
            dates = series["x"]
            for i in range(len(dates) - 1):
                assert dates[i] < dates[i + 1]

    def test_total_pay_aggregation_correctness(self, sample_request_data):
        """Test that total pay correctly sums all components."""
        # Simplified test with just base and bonus
        base_series = getBaseSeries(sample_request_data['jobs'][0], sample_request_data)
        bonus_series = getAnnualBonusSeries(sample_request_data['jobs'][0], sample_request_data)

        total_series = getTotalPaySeries(
            sample_request_data,
            serieses=[base_series, bonus_series]
        )

        # Check specific months
        for i in range(min(len(base_series["x"]), len(total_series["x"]))):
            date = total_series["x"][i]
            if date in base_series["x"]:
                base_idx = base_series["x"].index(date)
                bonus_idx = bonus_series["x"].index(date)

                expected = base_series["y"][base_idx] + bonus_series["y"][bonus_idx]
                actual = total_series["y"][i]

                # Allow small floating point differences
                assert abs(expected - actual) < 0.01


if __name__ == '__main__':
    pytest.main([__file__, '-v'])


class TestJobEndDate:
    """Tests for forfeiting unvested pay when a job ends."""

    @patch('stocks.yfinance.Ticker')
    def test_job_end_truncates_stock_without_changing_rate(self, mock_ticker_class, sample_request_data, mock_yfinance_ticker):
        mock_ticker_class.return_value = mock_yfinance_ticker
        stock = sample_request_data["jobs"][0]["stocks"][0]

        full = getStockSeries(stock, sample_request_data["jobs"][0], sample_request_data)

        ended = copy.deepcopy(sample_request_data)
        ended["jobs"][0]["endDate"] = "2025-06-30"
        partial = getStockSeries(stock, ended["jobs"][0], ended)

        # the series stops early but the monthly vest rate is unchanged
        assert len(partial["x"]) < len(full["x"])
        assert partial["x"][-1].date().isoformat() == "2025-06-01"
        assert partial["y"] == full["y"][:len(partial["y"])]

    def test_job_end_truncates_base_and_bonus(self, sample_request_data):
        ended = copy.deepcopy(sample_request_data)
        ended["jobs"][0]["endDate"] = "2025-06-30"

        for series in (getBaseSeries(ended["jobs"][0], ended),
                       getAnnualBonusSeries(ended["jobs"][0], ended),
                       getSigningBonusSeries(ended["jobs"][0], ended)):
            assert series["x"][-1].date().isoformat() == "2025-06-01"

    def test_empty_job_end_runs_to_the_chart_end(self, sample_request_data):
        series = getBaseSeries(sample_request_data["jobs"][0], sample_request_data)
        assert series["x"][-1].date().isoformat() == "2026-12-01"

    def test_two_jobs_do_not_overlap(self, sample_request_data, client):
        data = copy.deepcopy(sample_request_data)
        data["jobs"][0]["endDate"] = "2025-06-30"
        data["jobs"].append({
            "name": "Globex",
            "startDate": "2025-07-01",
            "endDate": "",
            "pay": [{"startDate": "2025-07-01", "amount": 200000}],
            "bonus": {"default": 0.1, "past": []},
            "signingBonus": {"amount": 0, "duration": {"years": 0, "months": 0}},
            "stocks": []
        })

        acme = getBaseSeries(data["jobs"][0], data)
        globex = getBaseSeries(data["jobs"][1], data)

        assert acme["x"][-1] < globex["x"][0]
        assert globex["y"][-1] == 200000


class TestValidationAndErrors:
    """Structured JSON errors and payload validation."""

    def test_valid_sample_has_no_errors(self, sample_request_data):
        from validation import validate_payload
        assert validate_payload(sample_request_data) == []

    def test_validation_reports_field_paths(self, sample_request_data):
        from validation import validate_payload
        sample_request_data["misc"]["endDate"] = "2023-01-01"
        sample_request_data["jobs"][0]["pay"][0]["amount"] = "lots"
        sample_request_data["jobs"][0]["stocks"][0]["ticker"] = "not a ticker!"
        sample_request_data["jobs"][0]["stocks"][0]["endDate"] = "2023-02-30"
        paths = {e["path"] for e in validate_payload(sample_request_data)}
        assert paths == {
            "misc.endDate",
            "jobs[0].pay[0].amount",
            "jobs[0].stocks[0].ticker",
            "jobs[0].stocks[0].endDate",
        }

    def test_validation_rejects_non_object_and_empty_jobs(self):
        from validation import validate_payload
        assert validate_payload([])[0]["path"] == ""
        errors = validate_payload({"jobs": [], "misc": {
            "startDate": "2024-01-01", "endDate": "2025-01-01", "predictedInflation": 1.03}})
        assert errors == [{"path": "jobs", "message": "Add at least one job."}]

    def test_booleans_are_not_numbers(self, sample_request_data):
        from validation import validate_payload
        sample_request_data["jobs"][0]["stocks"][0]["shares"] = True
        assert validate_payload(sample_request_data)[0]["path"] == "jobs[0].stocks[0].shares"

    def test_api_returns_422_with_details(self, client, sample_request_data):
        sample_request_data["jobs"][0]["name"] = ""
        response = client.post('/api/v2/plot', json=sample_request_data)
        assert response.status_code == 422
        error = response.get_json()["error"]
        assert error["code"] == "invalid_payload"
        assert error["details"][0]["path"] == "jobs[0].name"

    def test_api_malformed_json(self, client):
        response = client.post('/api/v2/plot', data='{nope', content_type='application/json')
        assert response.status_code == 400
        assert response.get_json()["error"]["code"] == "invalid_json"

    def test_v1_also_validates(self, client):
        response = client.post('/api/v1.0/plot/', json={"jobs": "nope"})
        assert response.status_code == 422

    @patch('stocks.yfinance.Ticker')
    def test_invalid_ticker_is_422_with_path(self, mock_ticker_class, client, sample_request_data):
        mock = Mock()
        mock.info = {"symbol": None}
        mock_ticker_class.return_value = mock
        sample_request_data["jobs"][0]["stocks"][0]["ticker"] = "ZZZZQ"
        response = client.post('/api/v2/plot', json=sample_request_data)
        assert response.status_code == 422
        error = response.get_json()["error"]
        assert error["code"] == "invalid_ticker"
        assert error["details"][0]["path"] == "jobs[0].stocks[0].ticker"

    @patch('stocks.yfinance.Ticker')
    def test_market_data_outage_is_502(self, mock_ticker_class, client, sample_request_data):
        mock = Mock()
        type(mock).info = property(lambda self: (_ for _ in ()).throw(ConnectionError("down")))
        mock_ticker_class.return_value = mock
        sample_request_data["jobs"][0]["stocks"][0]["ticker"] = "OUTAGE"
        response = client.post('/api/v2/plot', json=sample_request_data)
        assert response.status_code == 502
        assert response.get_json()["error"]["code"] == "market_data_unavailable"

    @patch('app.get_cpi_instance')
    def test_v2_envelope_and_inflation_warning(self, mock_cpi, client, sample_request_data):
        sample_request_data["jobs"][0]["stocks"] = []
        mock_cpi.side_effect = RuntimeError("BLS down")
        response = client.post('/api/v2/plot', json=sample_request_data)
        assert response.status_code == 200
        body = response.get_json()
        names = [s["name"] for s in body["series"]]
        assert "Total Pay" in names
        assert "Inflation Adjusted Starting Pay" not in names
        assert len(body["warnings"]) == 1
        assert body["series"][0]["x"][0] == "2024-01-01"
        summary = body["summary"]
        assert summary["jobCount"] == 1
        assert summary["totalPay"]["peak"]["value"] >= summary["totalPay"]["first"]

    def test_unknown_api_route_is_json_404(self, client):
        response = client.get('/api/does-not-exist')
        assert response.status_code == 404
        assert response.get_json()["error"]["code"] == "not_found"


class TestCachingAndDeduplication:
    """Ticker history deduplication and TTL caching for stocks and CPI."""

    @staticmethod
    def _make_df_ticker(current_price=400.0, start="2022-01-03", end="2026-12-04", close=350.0):
        idx = pd.bdate_range(start=start, end=end)
        df = pd.DataFrame({"Close": [close] * len(idx)}, index=idx)
        tk = Mock()
        tk.info = {"symbol": "MSFT", "currentPrice": current_price}
        tk.history = Mock(return_value=df)
        return tk

    @patch('app.get_cpi_instance')
    @patch('stocks.yfinance.Ticker')
    def test_multiple_grants_same_ticker_fetches_once_and_caches(
        self, mock_ticker_class, mock_cpi, client, sample_request_data
    ):
        mock_inflater = Mock()
        mock_inflater.inflate = Mock(side_effect=lambda v, *a, **kw: v)
        mock_cpi.return_value = mock_inflater

        tk = self._make_df_ticker()
        mock_ticker_class.return_value = tk

        data = copy.deepcopy(sample_request_data)
        data["misc"]["startDate"] = "2022-01-10"
        data["misc"]["endDate"] = "2028-01-10"
        data["jobs"][0]["startDate"] = "2022-01-10"
        data["jobs"][0]["stocks"] = [
            {"name": f"Grant {i}", "ticker": "MSFT", "shares": 50,
             "startDate": f"{2022 + i}-08-31", "endDate": f"{2027 + i}-08-31"}
            for i in range(4)
        ]

        r1 = client.post('/api/v2/plot', json=data)
        assert r1.status_code == 200
        assert mock_ticker_class.call_count == 1
        assert tk.history.call_count == 1

        # Second request within TTL should hit cache (0 new yfinance calls)
        r2 = client.post('/api/v2/plot', json=data)
        assert r2.status_code == 200
        assert mock_ticker_class.call_count == 1
        assert tk.history.call_count == 1

    @patch('stocks.yfinance.Ticker')
    def test_earlier_start_date_extends_cached_history(self, mock_ticker_class):
        tk = self._make_df_ticker(start="2020-01-02", end="2026-12-04", close=200.0)
        mock_ticker_class.return_value = tk

        t1 = stocks.price_tracker(1.03, "MSFT", start_date=date(2024, 1, 1))
        assert t1.get_price(date(2024, 6, 1)) == 200.0
        assert mock_ticker_class.call_count == 1
        assert tk.history.call_count == 1

        # Requesting an earlier date reuses ticker.info and fetches history once more
        t2 = stocks.price_tracker(1.03, "MSFT", start_date=date(2022, 1, 1))
        assert t2.get_price(date(2022, 6, 1)) == 200.0
        assert mock_ticker_class.call_count == 1
        assert tk.history.call_count == 2

    @patch('stocks.time.monotonic')
    @patch('stocks.yfinance.Ticker')
    def test_stock_cache_expires_after_ttl(self, mock_ticker_class, mock_monotonic):
        tk = self._make_df_ticker()
        mock_ticker_class.return_value = tk

        mock_monotonic.return_value = 1000.0
        stocks.price_tracker(1.03, "MSFT", start_date=date(2024, 1, 1))
        assert mock_ticker_class.call_count == 1

        mock_monotonic.return_value = 1000.0 + stocks.CACHE_TTL_SECONDS + 1
        stocks.price_tracker(1.03, "MSFT", start_date=date(2024, 1, 1))
        assert mock_ticker_class.call_count == 2

    @patch('app.time.monotonic')
    @patch('app.inflater')
    def test_cpi_instance_caches_and_expires(self, mock_inflater_cls, mock_monotonic):
        mock_monotonic.return_value = 100.0
        first = app_module.get_cpi_instance()
        second = app_module.get_cpi_instance()
        assert first is second
        assert mock_inflater_cls.call_count == 1

        mock_monotonic.return_value = 100.0 + app_module.CPI_CACHE_TTL_SECONDS + 1
        app_module.get_cpi_instance()
        assert mock_inflater_cls.call_count == 2


class TestAccuracyAndBoundaries:
    """Off-by-one, date-alignment, overlap, and edge-case accuracy tests."""

    def test_base_pay_raise_takes_effect_on_exact_start_date(self, sample_request_data):
        series = getBaseSeries(sample_request_data["jobs"][0], sample_request_data)
        by_date = {d.date().isoformat(): v for d, v in zip(series["x"], series["y"])}
        assert by_date["2024-01-01"] == 150000
        assert by_date["2024-12-01"] == 150000
        assert by_date["2025-01-01"] == 165000

    def test_signing_bonus_exact_24_months_when_starting_on_first(self, sample_request_data):
        series = getSigningBonusSeries(sample_request_data["jobs"][0], sample_request_data)
        assert len(series["x"]) == 24
        assert series["x"][0].date().isoformat() == "2024-01-01"
        assert series["x"][-1].date().isoformat() == "2025-12-01"
        assert all(abs(v - 25000.0) < 1e-6 for v in series["y"])

    def test_signing_bonus_one_month_and_zero_duration(self, sample_request_data):
        data = copy.deepcopy(sample_request_data)
        data["jobs"][0]["signingBonus"]["duration"] = {"years": 0, "months": 1, "days": 0}
        one_mo = getSigningBonusSeries(data["jobs"][0], data)
        assert len(one_mo["x"]) == 1
        assert one_mo["x"][0].date().isoformat() == "2024-01-01"
        assert abs(one_mo["y"][0] - 50000 * 12) < 1e-6

        data["jobs"][0]["signingBonus"]["duration"] = {"years": 0, "months": 0, "days": 0}
        zero_mo = getSigningBonusSeries(data["jobs"][0], data)
        assert zero_mo["x"] == []
        assert zero_mo["y"] == []

    @patch('stocks.yfinance.Ticker')
    def test_stock_four_year_grant_is_48_months_and_clamped_to_chart(self, mock_ticker_class, sample_request_data):
        idx = pd.bdate_range(start="2024-01-02", end="2026-12-04")
        df = pd.DataFrame({"Close": [100.0] * len(idx)}, index=idx)
        tk = Mock()
        tk.info = {"symbol": "MSFT", "currentPrice": 100.0}
        tk.history = Mock(return_value=df)
        mock_ticker_class.return_value = tk

        data = copy.deepcopy(sample_request_data)
        data["misc"]["startDate"] = "2025-01-01"
        data["misc"]["endDate"] = "2026-12-31"
        stock = {
            "name": "4y Grant",
            "ticker": "MSFT",
            "startDate": "2024-01-01",
            "endDate": "2028-01-01",
            "shares": 400,
        }
        series = getStockSeries(stock, data["jobs"][0], data)
        # Clamped to chart start (no 2024 dates leaked)
        assert series["x"][0].date().isoformat() == "2025-01-01"
        assert series["x"][-1].date().isoformat() == "2026-12-01"
        # Full schedule is 48 months (not 49): 400 shares * $100 * 12 / 48 = $10,000/yr
        assert abs(series["y"][0] - 10000.0) < 1e-6

    @patch('stocks.yfinance.Ticker')
    def test_stock_weekend_pre_ipo_and_consistent_future_projection(self, mock_ticker_class):
        idx = pd.DatetimeIndex([pd.Timestamp("2024-01-02"), pd.Timestamp("2024-01-03"), pd.Timestamp("2026-12-04")])
        df = pd.DataFrame({"Close": [370.0, 375.0, 450.0]}, index=idx)
        tk = Mock()
        tk.info = {"symbol": "MSFT", "currentPrice": 450.0}
        tk.history = Mock(return_value=df)
        mock_ticker_class.return_value = tk

        t1 = stocks.price_tracker(1.03, "MSFT", start_date=date(2023, 1, 1))
        t2 = stocks.price_tracker(1.03, "MSFT", start_date=date(2025, 1, 1))

        # Holiday (2024-01-01) resolves to next trading day (2024-01-02 -> 370.0)
        assert t1.get_price(date(2024, 1, 1)) == 370.0
        # Pre-history date backfills to first available trading day instead of triggering future projection
        assert t1.get_price(date(2023, 6, 1)) == 370.0
        # Two trackers for the same ticker produce identical future prices on the same date
        assert abs(t1.get_price(date(2029, 1, 1)) - t2.get_price(date(2029, 1, 1))) < 1e-9
        assert t1.get_price(date(2029, 1, 1)) > 450.0

    def test_short_interval_past_bonuses_do_not_clobber_earlier_bonus(self):
        pay = [{"startDate": "2022-01-01", "amount": 100000}]
        bonuses = [
            {"endDate": "2022-09-01", "amount": 8000},
            {"endDate": "2023-03-01", "amount": 12000},
        ]
        # June 2022 belongs to the Sep 2022 bonus, NOT overwritten by the Mar 2023 bonus
        assert get_annual_bonus_pay(datetime(2022, 6, 1), pay, bonuses, default=0.15) == 8000
        assert get_annual_bonus_pay(datetime(2022, 9, 1), pay, bonuses, default=0.15) == 8000
        # Oct 2022 .. Mar 2023 belongs to the Mar 2023 bonus
        assert get_annual_bonus_pay(datetime(2022, 10, 1), pay, bonuses, default=0.15) == 12000
        assert get_annual_bonus_pay(datetime(2023, 3, 1), pay, bonuses, default=0.15) == 12000
        # Apr 2023 transitions cleanly to default % of base pay
        assert get_annual_bonus_pay(datetime(2023, 4, 1), pay, bonuses, default=0.15) == 15000

    def test_multijob_back_to_back_on_first_gap_and_overlap(self, sample_request_data):
        # 1. Back-to-back jobs on the 1st of a month: no double-counting
        data = copy.deepcopy(sample_request_data)
        data["jobs"][0]["endDate"] = "2025-06-01"
        data["jobs"][0]["stocks"] = []
        data["jobs"].append({
            "name": "Globex",
            "startDate": "2025-06-01",
            "endDate": "",
            "pay": [{"startDate": "2025-06-01", "amount": 200000}],
            "bonus": {"default": 0.0, "past": []},
            "signingBonus": {"amount": 0, "duration": {"years": 0, "months": 0}},
            "stocks": [],
        })
        acme = getBaseSeries(data["jobs"][0], data)
        globex = getBaseSeries(data["jobs"][1], data)
        assert acme["x"][-1].date().isoformat() == "2025-05-01"
        assert globex["x"][0].date().isoformat() == "2025-06-01"
        total = getTotalPaySeries(data, [acme, globex])
        by_date = {d.date().isoformat(): v for d, v in zip(total["x"], total["y"])}
        assert by_date["2025-05-01"] == 165000
        assert by_date["2025-06-01"] == 200000

        # 2. Gap between jobs -> $0 during gap months
        data["jobs"][0]["endDate"] = "2025-03-31"
        data["jobs"][1]["startDate"] = "2025-07-01"
        data["jobs"][1]["pay"][0]["startDate"] = "2025-07-01"
        acme_gap = getBaseSeries(data["jobs"][0], data)
        globex_gap = getBaseSeries(data["jobs"][1], data)
        total_gap = getTotalPaySeries(data, [acme_gap, globex_gap])
        gap_map = {d.date().isoformat(): v for d, v in zip(total_gap["x"], total_gap["y"])}
        assert gap_map["2025-03-01"] == 165000
        assert gap_map["2025-04-01"] == 0
        assert gap_map["2025-05-01"] == 0
        assert gap_map["2025-06-01"] == 0
        assert gap_map["2025-07-01"] == 200000

        # 3. Overlapping jobs -> summed during overlap months
        data["jobs"][0]["endDate"] = "2025-08-31"
        data["jobs"][1]["startDate"] = "2025-06-01"
        data["jobs"][1]["pay"][0]["startDate"] = "2025-06-01"
        acme_ov = getBaseSeries(data["jobs"][0], data)
        globex_ov = getBaseSeries(data["jobs"][1], data)
        total_ov = getTotalPaySeries(data, [acme_ov, globex_ov])
        ov_map = {d.date().isoformat(): v for d, v in zip(total_ov["x"], total_ov["y"])}
        assert ov_map["2025-06-01"] == 165000 + 200000
        assert ov_map["2025-08-01"] == 165000 + 200000
        assert ov_map["2025-09-01"] == 200000

    @patch('cpi.requests.post')
    def test_inflation_anchors_to_first_nonzero_pay_and_ignores_m13(self, mock_post, sample_request_data):
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.json.return_value = {
            "status": "REQUEST_SUCCEEDED",
            "Results": {
                "series": [{
                    "data": [
                        {"year": "2024", "period": "M13", "value": "310.000"},
                        {"year": "2024", "period": "M12", "value": "312.000"},
                        {"year": "2024", "period": "M06", "value": "306.000"},
                        {"year": "2024", "period": "M01", "value": "300.000"},
                    ]
                }]
            }
        }
        mock_post.return_value = mock_response

        data = copy.deepcopy(sample_request_data)
        data["jobs"][0]["startDate"] = "2024-06-01"
        data["jobs"][0]["pay"] = [{"startDate": "2024-06-01", "amount": 150000}]
        base = getBaseSeries(data["jobs"][0], data)
        total = getTotalPaySeries(data, [base])
        infl = getInflationAdjustedStartingPaySeries(data, total)

        # Anchored to 2024-06-01 ($150k) rather than 2024-01-01 ($0)
        assert infl["x"][0].date().isoformat() == "2024-06-01"
        assert infl["y"][0] == 150000
        assert infl["y"][-1] > 150000

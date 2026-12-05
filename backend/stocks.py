from bisect import bisect_left
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
import math
import threading
import time
import pandas as pd
import yfinance
from yfinance import Ticker

CACHE_TTL_SECONDS = 1800  # 30 minutes

ticker_cache: dict[str, Ticker] = {}


@dataclass
class _CachedTickerData:
    symbol: str
    fetched_at: float
    current_price: float
    history_start: date | None = None
    dates: list[date] = field(default_factory=list)
    closes: list[float] = field(default_factory=list)

    @property
    def latest_trading_date(self) -> date | None:
        return self.dates[-1] if self.dates else None


_price_cache: dict[str, _CachedTickerData] = {}
_ticker_locks_guard = threading.Lock()
_ticker_locks: dict[str, threading.Lock] = {}


def _get_ticker_lock(symbol: str) -> threading.Lock:
    with _ticker_locks_guard:
        lock = _ticker_locks.get(symbol)
        if lock is None:
            lock = threading.Lock()
            _ticker_locks[symbol] = lock
        return lock


def clear_cache() -> None:
    """Clear all cached ticker objects and market data (intended for tests)."""
    with _ticker_locks_guard:
        _price_cache.clear()
        ticker_cache.clear()


def _to_date(value: date | datetime | pd.Timestamp) -> date:
    if isinstance(value, (datetime, pd.Timestamp)):
        return value.date()
    return value


def _parse_history(hist, fetch_start: date, fetch_end: date) -> tuple[list[date], list[float]]:
    """Extract sorted (dates, closes) from a yfinance DataFrame (or test Mock)."""
    if hist is None or getattr(hist, "empty", True):
        return [], []

    if isinstance(hist, pd.DataFrame):
        if "Close" not in hist.columns:
            return [], []
        close = hist["Close"].dropna()
        if close.empty:
            return [], []
        dates = [ts.date() if isinstance(ts, (datetime, pd.Timestamp)) else ts for ts in close.index]
        closes = [float(v) for v in close.values]
        return dates, closes

    # Fallback for unit-test Mock objects exposing hist["Close"].iloc[0]
    price = float(hist["Close"].iloc[0])
    end_d = min(fetch_end, date.today())
    if end_d < fetch_start:
        end_d = fetch_start
    if fetch_start == end_d:
        return [fetch_start], [price]
    return [fetch_start, end_d], [price, price]


def _fetch_history_for_ticker(tk: Ticker, fetch_start: date) -> tuple[list[date], list[float]]:
    today = date.today()
    if fetch_start > today:
        return [], []
    # yfinance end is exclusive; +2 days ensures today's close is included across timezones
    fetch_end = today + timedelta(days=2)
    hist = tk.history(start=fetch_start, end=fetch_end)
    return _parse_history(hist, fetch_start, today)


def _get_or_fetch_ticker_data(symbol: str, start_date: date | None = None) -> _CachedTickerData:
    lock = _get_ticker_lock(symbol)
    with lock:
        now = time.monotonic()
        entry = _price_cache.get(symbol)
        if entry is not None and (now - entry.fetched_at) < CACHE_TTL_SECONDS:
            if start_date is not None and start_date <= date.today():
                if entry.history_start is None or start_date < entry.history_start:
                    tk = ticker_cache.get(symbol) or yfinance.Ticker(symbol)
                    ticker_cache[symbol] = tk
                    dates, closes = _fetch_history_for_ticker(tk, start_date)
                    entry.dates = dates
                    entry.closes = closes
                    entry.history_start = start_date
            return entry

        tk = yfinance.Ticker(symbol)
        ticker_cache[symbol] = tk

        info = tk.info

        # Validate we got actual ticker data (invalid tickers lack 'symbol' field)
        if not isinstance(info, dict) or "symbol" not in info or info.get("symbol") is None:
            raise ValueError(
                f"Invalid or delisted ticker symbol: '{symbol}'. "
                f"Please verify the ticker symbol is correct and actively traded."
            )

        current_price: float | None = (
            info.get("currentPrice")
            or info.get("regularMarketPrice")
            or info.get("previousClose")
        )

        if current_price is None or current_price <= 0:
            raise ValueError(
                f"Could not fetch current price for ticker '{symbol}'. "
                f"The ticker may be delisted, have no trading activity, or be invalid. "
                f"Available price data: currentPrice={info.get('currentPrice')}, "
                f"regularMarketPrice={info.get('regularMarketPrice')}, "
                f"previousClose={info.get('previousClose')}"
            )

        dates: list[date] = []
        closes: list[float] = []
        history_start: date | None = None
        if start_date is not None and start_date <= date.today():
            dates, closes = _fetch_history_for_ticker(tk, start_date)
            history_start = start_date

        entry = _CachedTickerData(
            symbol=symbol,
            fetched_at=now,
            current_price=float(current_price),
            history_start=history_start,
            dates=dates,
            closes=closes,
        )
        _price_cache[symbol] = entry
        return entry


class price_tracker:
    def __init__(self, predictedInflation: float, ticker: str, start_date: date | datetime | pd.Timestamp | None = None):
        self.symbol = ticker.strip().upper()
        self.predictedInflation = predictedInflation
        normalized_start = _to_date(start_date) if start_date is not None else None

        self._data = _get_or_fetch_ticker_data(self.symbol, normalized_start)
        self.ticker = ticker_cache[self.symbol]
        self.currentPrice: float = self._data.current_price
        self.cutOffDate: date | None = self._data.latest_trading_date

    def _project_future_price(self, target_date: date) -> float:
        anchor = self._data.latest_trading_date or self.cutOffDate or date.today()
        years_difference = max(0.0, (target_date - anchor).days / 365.25)
        r = self.predictedInflation - 1
        return float(self.currentPrice * math.exp(r * years_difference))

    def get_price(self, dt: date | datetime | pd.Timestamp) -> float:
        d = _to_date(dt)
        today = date.today()

        if d > today:
            return self._project_future_price(d)

        # Ensure bulk history covers date `d` (at most one fetch per earlier range)
        if self._data.history_start is None or d < self._data.history_start:
            self._data = _get_or_fetch_ticker_data(self.symbol, d)
            self.cutOffDate = self._data.latest_trading_date

        dates = self._data.dates
        closes = self._data.closes

        if not dates:
            # No historical rows available (e.g. brand-new listing or empty mock)
            if self.cutOffDate is None:
                self.cutOffDate = d
            return self._project_future_price(d)

        idx = bisect_left(dates, d)
        if idx < len(dates):
            # Exact trading day, next trading day after weekend/holiday, or
            # first available trading day if `d` predates the ticker's history.
            return closes[idx]

        # `d` is between the latest trading day and today (e.g. weekend/holiday)
        return self.currentPrice

# Total Compensation

A full-stack web application that visualizes total compensation over time for employees with complex pay structures (base pay, bonuses, stock awards, inflation adjustment).

**Hosted instance**: https://total-compensation.onrender.com/
**License**: MIT

## Project Structure

```
total-compensation/
├── .devcontainer/              # Dev container configuration
│   ├── devcontainer.json       # Container image, features, mounts, hooks
│   ├── post-create.sh          # One-time setup: deps, Claude Code, Chrome
│   └── post-start.sh           # Every reconnect: Claude config symlinks
├── .github/workflows/
│   └── docker-publish.yml      # CI: build & push Docker image to GHCR
├── .vscode/
│   ├── launch.json             # Debug configs (Flask backend, Edge frontend)
│   └── settings.json           # Editor formatting rules
├── backend/
│   ├── app.py                  # Flask application (API endpoints, JSON errors, static serving)
│   ├── validation.py           # Request payload validation + ApiError
│   ├── cpi.py                  # CPI inflation calculations via BLS API
│   ├── stocks.py               # Stock price tracking via yfinance
│   ├── requirements.txt        # Python dependencies (pinned versions)
│   ├── .env                    # Environment config (STATIC_ROOT, BLS_API_KEY, BLS_CACHE_DIR)
│   ├── pytest.ini              # Test configuration
│   ├── test_app.py             # Unit/integration tests
│   ├── test_e2e.py             # End-to-end API tests
│   └── test_selenium_e2e.py    # Selenium browser tests
├── frontend/
│   ├── src/
│   │   ├── App.tsx             # App shell: state, auto-refreshing chart panel, import/export, toasts
│   │   ├── Editor.tsx          # Chart settings + collapsible job cards
│   │   ├── fields.tsx          # Field/NumberField/TextField inputs with inline errors, icons
│   │   ├── Chart.tsx           # Plotly chart (lazy-loaded, plotly.js-basic-dist-min)
│   │   ├── api.ts              # fetchPlot(): POST /api/v2/plot, maps failures to PlotError
│   │   ├── validate.ts         # Client-side mirror of backend/validation.py
│   │   ├── ErrorBoundary.tsx   # Keeps UI crashes from blanking the page
│   │   ├── format.ts           # Money/date formatting helpers
│   │   ├── RequestPayload.ts   # Request types, JSON import parsing + legacy migration
│   │   └── ResponsePayload.ts  # API response + error types
│   ├── public/                 # Static HTML, manifest
│   ├── build/                  # Production build output (generated)
│   ├── package.json            # Node dependencies
│   └── tsconfig.json           # TypeScript config (strict mode)
├── Dockerfile                  # Multi-stage: Python backend + Node frontend
├── docker-compose.yml          # Single service composition
└── README.md                   # Project documentation
```

## Tech Stack

- **Frontend**: React 19, TypeScript 5, Plotly.js, Create React App
- **Backend**: Flask, pandas, yfinance (stock prices), BLS API (CPI inflation)
- **Testing**: pytest, Selenium (Chrome)
- **Production**: waitress WSGI server, multi-stage Docker build
- **CI/CD**: GitHub Actions → GitHub Container Registry, hosted on Render

## Development

### Running locally (dev container)

Dependencies are installed automatically by `post-create.sh`. To run:

- **Backend**: `cd backend && flask run --port 8000`
- **Frontend**: `cd frontend && npm start` (port 3000, hot-reload)
- The CRA dev server proxies `/api` to `localhost:8000` (`proxy` in `frontend/package.json`)
- Frontend checks: `npx tsc --noEmit`, `CI=true npm test`, `CI=true npm run build`

### Running via Docker

```bash
docker-compose up
```

### Running tests

```bash
cd backend && pytest                              # Unit + integration tests
cd backend && pytest test_e2e.py                  # End-to-end API tests
cd backend && pytest test_selenium_e2e.py         # Selenium browser tests
```

## API

- `POST /api/v2/plot` - Accepts compensation data, returns `{series, warnings, summary}` (ISO dates). Used by the frontend.
- `POST /api/v1.0/plot/` - Legacy: same input, returns a bare list of series
- `GET /api/health` - Liveness check
- Errors from any `/api/` route are JSON: `{"error": {"code", "message", "details?": [{"path", "message"}]}}`
  - 400 `invalid_json`, 415 `unsupported_media_type`, 422 `invalid_payload` / `invalid_ticker`, 502 `market_data_unavailable`, 500 `internal_error`
  - `path` is like `jobs[0].stocks[1].ticker`; the frontend shows the message next to that field
- `GET /` - Serves the React frontend

## Key Decisions

- **yfinance for stock data**: Yahoo Finance API doesn't support CORS, so stock lookups must go through the backend
- **BLS API for inflation**: Custom CPI inflater in `cpi.py` (lightweight alternative to the `cpi` PyPI package)
- **Import/Export for state**: Form data is saved by exporting a JSON file and re-importing it, rather than hidden browser state
- **Multi-stage Docker build**: Keeps the production image small (Python alpine + pre-built React assets)

## Agent Instructions

### Dependencies

- **Python packages**: Add to `backend/requirements.txt` with pinned versions AND to `.devcontainer/post-create.sh` (the pip install line already reads from requirements.txt, so just update the file)
- **Node packages**: Add via `npm install` in `frontend/` - post-create.sh already runs `npm install` from package.json
- **System packages**: Add `sudo apt-get install -y <package>` to `.devcontainer/post-create.sh`
- **Always update `post-create.sh`** when adding any new system-level dependency so it survives container teardown

### Code conventions

- Backend Python code follows standard Flask patterns - routes in `app.py`, utilities in separate modules
- Frontend uses TypeScript strict mode - maintain type safety, don't use `any`
- Keep interfaces in their own files (`RequestPayload.ts`, `ResponsePayload.ts`)
- Tests go alongside the code they test in the `backend/` directory

### Testing

- Write pytest tests for new backend functionality in `test_app.py`
- Run the full test suite before considering work complete
- Selenium tests require Chrome (installed by post-create.sh)

### Documentation

- Update this CLAUDE.md when making structural changes or adding new conventions
- Update README.md for user-facing feature changes

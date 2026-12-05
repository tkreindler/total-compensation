import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App";
import ErrorBoundary from "./ErrorBoundary";

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

root.render(
    <ErrorBoundary fallback={(_, error) => (
        <div className="fatal" role="alert">
            <h1>Something went wrong</h1>
            <p>The page hit an unexpected error and couldn't continue.</p>
            <pre>{error.message}</pre>
            <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>Reload</button>
        </div>
    )}>
        <App />
    </ErrorBoundary>
);

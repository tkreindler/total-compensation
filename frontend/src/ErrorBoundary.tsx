import React from "react";

interface Props {
    fallback: (reset: () => void, error: Error) => React.ReactNode;
    children: React.ReactNode;
}

interface State {
    error: Error | null;
}

/** Keeps a crash in one part of the page from blanking the whole app. */
export default class ErrorBoundary extends React.Component<Props, State> {
    state: State = { error: null };

    static getDerivedStateFromError(error: Error): State {
        return { error };
    }

    componentDidCatch(error: Error, info: React.ErrorInfo) {
        console.error("UI error:", error, info.componentStack);
    }

    reset = () => this.setState({ error: null });

    render() {
        if (this.state.error) {
            return this.props.fallback(this.reset, this.state.error);
        }
        return this.props.children;
    }
}

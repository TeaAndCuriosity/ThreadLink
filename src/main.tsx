import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import InputContextMenu from "./components/InputContextMenu";
import "./App.css";

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            fontFamily: "var(--font-ui, system-ui)",
            color: "#18181b",
            background: "#f3f3f3",
            minHeight: "100vh",
          }}
        >
          <h3 style={{ marginTop: 0 }}>Thread Link encountered a render error</h3>
          <pre
            className="mf-selectable-error"
            style={{
              padding: 12,
              background: "#fff",
              border: "1px solid #e4e4e7",
              borderRadius: 8,
              overflow: "auto",
              fontSize: 12,
            }}
          >
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              marginTop: 12,
              padding: "6px 14px",
              borderRadius: 6,
              border: "1px solid #1248b0",
              background: "#1248b0",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            Reload App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Block browser context menu everywhere so WebView2 never shows Edge's menu
window.addEventListener(
  "contextmenu",
  (e) => {
    e.preventDefault();
  },
  false,
);

// Block browser DevTools / view-source / refresh shortcuts so app behaves purely standalone
window.addEventListener("keydown", (e) => {
  const key = e.key.toUpperCase();
  const isBrowserShortcut =
    e.key === "F12" ||
    e.key === "F5" ||
    ((e.ctrlKey || e.metaKey) &&
      e.shiftKey &&
      (key === "I" || key === "J" || key === "C")) ||
    ((e.ctrlKey || e.metaKey) &&
      (key === "U" || key === "P" || key === "S" || key === "G"));
  if (isBrowserShortcut) {
    e.preventDefault();
    e.stopPropagation();
  }
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
      <InputContextMenu />
    </ErrorBoundary>
  </React.StrictMode>,
);

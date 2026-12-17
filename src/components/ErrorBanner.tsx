import { useState } from "react";
import { CheckmarkRegular, CopyRegular } from "@fluentui/react-icons";
import { downloadClient } from "../services/downloadClient";

interface ErrorBannerProps {
  message: string;
  compact?: boolean;
}

export default function ErrorBanner({ message, compact = false }: ErrorBannerProps) {
  const [copied, setCopied] = useState(false);

  if (!message) return null;

  const handleCopy = () => {
    void downloadClient.writeClipboardText(message);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      className={`tl-error-banner ${compact ? "is-compact" : ""}`}
      role="alert"
      title={compact ? message : undefined}
    >
      <div className="tl-error-banner-text">
        {compact ? "Error" : message}
      </div>
      <button
        type="button"
        className="tl-error-copy-btn"
        title="Copy error details"
        onClick={handleCopy}
      >
        {copied ? (
          <CheckmarkRegular style={{ width: 13, height: 13 }} />
        ) : (
          <CopyRegular style={{ width: 13, height: 13 }} />
        )}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
}

import { useMemo, useState } from "react";
import { DownloadIcon } from "./WinIcons";

interface BatchGrabberViewProps {
  onQueueUrls: (urls: string[]) => Promise<void>;
}

function expandUrlLine(line: string): string[] {
  const match = line.match(/\[(\d+)-(\d+)\]/);
  if (!match) return [line];
  const [fullToken, startStr, endStr] = match;
  const start = Number(startStr);
  const end = Number(endStr);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 200) {
    return [line];
  }
  const padLen = startStr.length;
  const out: string[] = [];
  for (let i = start; i <= end; i++) {
    out.push(line.replace(fullToken, String(i).padStart(padLen, "0")));
  }
  return out;
}

export default function BatchGrabberView({ onQueueUrls }: BatchGrabberViewProps) {
  const [rawText, setRawText] = useState("");
  const [busy, setBusy] = useState(false);

  const expandedUrls = useMemo(() => {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("http://") || l.startsWith("https://"));
    return lines.flatMap(expandUrlLine);
  }, [rawText]);

  const handleQueueAll = async () => {
    if (expandedUrls.length === 0) return;
    setBusy(true);
    try {
      await onQueueUrls(expandedUrls);
      setRawText("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="shell-view">
      <header className="view-header">
        <div>
          <h2 className="view-title">Batch Grabber</h2>
          <p className="view-subtitle">
            Paste a list of URLs or use numeric patterns like{" "}
            <code>https://example.com/part-[01-10].zip</code>.
          </p>
        </div>

        <button
          type="button"
          className="primary-btn"
          disabled={expandedUrls.length === 0 || busy}
          onClick={() => void handleQueueAll()}
        >
          <DownloadIcon />
          <span>
            {busy ? "Queuing..." : `Queue ${expandedUrls.length} URL(s)`}
          </span>
        </button>
      </header>

      <div
        className="fluent-card"
        style={{
          padding: 14,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          flex: 1,
          minHeight: 0,
        }}
      >
        <textarea
          className="kv-input"
          autoComplete="off"
          spellCheck={false}
          style={{
            flex: 1,
            height: "auto",
            minHeight: 180,
            padding: 12,
            resize: "none",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
          }}
          placeholder={
            "Paste one URL per line...\nhttps://example.com/archive-[01-05].zip\nhttps://example.com/manual.pdf"
          }
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
        />

        <div
          style={{
            fontSize: 12,
            color: "var(--on-surface-variant)",
            display: "flex",
            justifyContent: "space-between",
          }}
        >
          <span>Detected {expandedUrls.length} valid HTTP/HTTPS link(s)</span>
          <span>Supports zero-padded ranges up to 200 items per pattern</span>
        </div>
      </div>
    </section>
  );
}

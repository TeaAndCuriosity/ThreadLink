import {
  AddRegular,
  ArrowCounterclockwiseRegular,
  ArrowDownloadRegular,
  BroomRegular,
  DeleteRegular,
  DocumentMultipleRegular,
  HandLeftRegular,
  PhoneLaptopRegular,
  PlayCircleRegular,
  RecordStopRegular,
  SettingsRegular,
  StopRegular,
} from "@fluentui/react-icons";
import {
  DEFAULT_TOOLBAR_PREFS,
  TOOLBAR_BUTTONS,
  type RibbonButtonId,
  type ToolbarPrefs,
} from "../config/toolbarConfig";

interface CustomizeToolbarViewProps {
  prefs: ToolbarPrefs;
  onChange: (next: ToolbarPrefs) => void;
  onClose: () => void;
}

export function renderRibbonFluentIcon(id: RibbonButtonId) {
  switch (id) {
    case "addUrl":
      return <AddRegular />;
    case "batch":
      return <DocumentMultipleRegular />;
    case "resume":
      return <ArrowDownloadRegular />;
    case "stop":
      return <StopRegular />;
    case "stopAll":
      return <HandLeftRegular />;
    case "delete":
      return <DeleteRegular />;
    case "clearDone":
      return <BroomRegular />;
    case "options":
      return <SettingsRegular />;
    case "startQueue":
      return <PlayCircleRegular />;
    case "stopQueue":
      return <RecordStopRegular />;
    case "devices":
      return <PhoneLaptopRegular />;
  }
}

function WinToggle({ checked }: { checked: boolean }) {
  return (
    <span className={`tl-win-toggle ${checked ? "is-on" : ""}`} aria-hidden="true">
      <span className="tl-win-toggle-thumb" />
    </span>
  );
}

export default function CustomizeToolbarView({
  prefs,
  onChange,
  onClose,
}: CustomizeToolbarViewProps) {
  const visibleCount = TOOLBAR_BUTTONS.filter((b) => prefs.visible[b.id]).length;
  const allVisible = visibleCount === TOOLBAR_BUTTONS.length;

  const handleShowAll = () => {
    const nextVisible = { ...prefs.visible };
    for (const btn of TOOLBAR_BUTTONS) {
      nextVisible[btn.id] = true;
    }
    onChange({ ...prefs, visible: nextVisible });
  };

  return (
    <div className="tl-customize-shell">
      {/* Layout & Display Card */}
      <div className="fluent-card settings-list-card tl-customize-card">
        <div className="settings-row tl-compact-row">
          <div className="settings-row-copy">
            <span className="tl-row-heading">Toolbar Size</span>
            <span className="tl-row-sub">Adjust icon scale in the command ribbon</span>
          </div>
          <div className="settings-segmented">
            <button
              type="button"
              className={`settings-seg-btn ${prefs.size === "small" ? "is-active" : ""}`}
              onClick={() => onChange({ ...prefs, size: "small" })}
            >
              Small
            </button>
            <button
              type="button"
              className={`settings-seg-btn ${prefs.size === "large" ? "is-active" : ""}`}
              onClick={() => onChange({ ...prefs, size: "large" })}
            >
              Large Icons
            </button>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={prefs.showLabels}
          className="settings-row tl-compact-row tl-interactive-row"
          onClick={() => onChange({ ...prefs, showLabels: !prefs.showLabels })}
        >
          <div className="settings-row-copy">
            <span className="tl-row-heading">Show Button Labels</span>
            <span className="tl-row-sub">Display text captions below ribbon icons</span>
          </div>
          <span className="tl-win-toggle-wrap">
            <span className="fluent-switch-state">
              {prefs.showLabels ? "On" : "Off"}
            </span>
            <WinToggle checked={prefs.showLabels} />
          </span>
        </button>
      </div>

      {/* Visible Buttons Grid Card */}
      <div className="fluent-card tl-customize-grid-card">
        <div className="tl-customize-section-hdr">
          <div className="tl-customize-section-title">
            <span>Toolbar Buttons</span>
            <span className="tl-count-chip">
              {visibleCount}/{TOOLBAR_BUTTONS.length}
            </span>
          </div>
          {!allVisible && (
            <button
              type="button"
              className="tl-text-action"
              onClick={handleShowAll}
            >
              Show All
            </button>
          )}
        </div>

        <div className="tl-toolbar-grid">
          {TOOLBAR_BUTTONS.map((btn) => {
            const checked = prefs.visible[btn.id];
            return (
              <button
                key={btn.id}
                type="button"
                role="switch"
                aria-checked={checked}
                className={`tl-toolbar-tile ${checked ? "is-on" : "is-off"}`}
                onClick={() =>
                  onChange({
                    ...prefs,
                    visible: { ...prefs.visible, [btn.id]: !checked },
                  })
                }
              >
                <span className="tl-toolbar-tile-icon">
                  {renderRibbonFluentIcon(btn.id)}
                </span>
                <span className="tl-toolbar-tile-label">{btn.label}</span>
                <WinToggle checked={checked} />
              </button>
            );
          })}
        </div>
      </div>

      {/* Footer */}
      <div className="tl-customize-footer">
        <button
          type="button"
          className="shell-pill-secondary kv-rect-btn"
          onClick={() => onChange(DEFAULT_TOOLBAR_PREFS)}
        >
          <ArrowCounterclockwiseRegular className="tl-footer-icon" />
          <span>Reset Defaults</span>
        </button>
        <button
          type="button"
          className="primary-btn compact-btn"
          onClick={onClose}
        >
          Done
        </button>
      </div>
    </div>
  );
}

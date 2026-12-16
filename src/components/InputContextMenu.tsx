import { useEffect, useRef, useState } from "react";
import { downloadClient } from "../services/downloadClient";

interface InputMenuState {
  target: HTMLInputElement | HTMLTextAreaElement;
  x: number;
  y: number;
  hasSelection: boolean;
  hasValue: boolean;
  isDisabled: boolean;
}

function setReactInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export default function InputContextMenu() {
  const [menu, setMenu] = useState<InputMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      const el = e.target as HTMLElement | null;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement
      ) {
        if (el.type === "checkbox" || el.type === "radio") {
          setMenu(null);
          return;
        }
        const start = el.selectionStart ?? 0;
        const end = el.selectionEnd ?? 0;
        setMenu({
          target: el,
          x: e.clientX,
          y: e.clientY,
          hasSelection: end > start,
          hasValue: el.value.length > 0,
          isDisabled: el.disabled || el.readOnly,
        });
      } else {
        setMenu(null);
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };

    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  if (!menu) return null;

  const { target, x, y, hasSelection, hasValue, isDisabled } = menu;

  const handleCopy = () => {
    const start = target.selectionStart ?? 0;
    const end = target.selectionEnd ?? 0;
    const selected = target.value.slice(start, end);
    if (selected) {
      void downloadClient.writeClipboardText(selected);
    }
    setMenu(null);
  };

  const handleCut = () => {
    if (isDisabled) return;
    const start = target.selectionStart ?? 0;
    const end = target.selectionEnd ?? 0;
    if (end > start) {
      const selected = target.value.slice(start, end);
      void downloadClient.writeClipboardText(selected);
      const next = target.value.slice(0, start) + target.value.slice(end);
      setReactInputValue(target, next);
      target.focus();
      target.setSelectionRange(start, start);
    }
    setMenu(null);
  };

  const handlePaste = async () => {
    if (isDisabled) return;
    try {
      const txt = await downloadClient.readClipboardText();
      if (!txt) {
        setMenu(null);
        return;
      }
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      const next = target.value.slice(0, start) + txt + target.value.slice(end);
      setReactInputValue(target, next);
      target.focus();
      const cursor = start + txt.length;
      target.setSelectionRange(cursor, cursor);
    } catch {
      // Ignore
    }
    setMenu(null);
  };

  const handleSelectAll = () => {
    target.focus();
    target.select();
    setMenu(null);
  };

  const handleClear = () => {
    if (isDisabled) return;
    setReactInputValue(target, "");
    target.focus();
    setMenu(null);
  };

  return (
    <div
      ref={menuRef}
      className="col-context-menu tl-entry-menu"
      style={{
        left: Math.min(x, window.innerWidth - 190),
        top: Math.max(8, Math.min(y, window.innerHeight - 195)),
        minWidth: 184,
      }}
      role="menu"
    >
      <button
        type="button"
        className="dropdown-menu-item tl-menu-split-item"
        disabled={!hasSelection || isDisabled}
        onClick={handleCut}
      >
        <span>Cut</span>
        <span className="tl-menu-shortcut">Ctrl+X</span>
      </button>
      <button
        type="button"
        className="dropdown-menu-item tl-menu-split-item"
        disabled={!hasSelection}
        onClick={handleCopy}
      >
        <span>Copy</span>
        <span className="tl-menu-shortcut">Ctrl+C</span>
      </button>
      <button
        type="button"
        className="dropdown-menu-item tl-menu-split-item"
        disabled={isDisabled}
        onClick={() => void handlePaste()}
      >
        <span>Paste</span>
        <span className="tl-menu-shortcut">Ctrl+V</span>
      </button>
      <div className="dropdown-divider" />
      <button
        type="button"
        className="dropdown-menu-item tl-menu-split-item"
        disabled={!hasValue}
        onClick={handleSelectAll}
      >
        <span>Select All</span>
        <span className="tl-menu-shortcut">Ctrl+A</span>
      </button>
      <button
        type="button"
        className="dropdown-menu-item"
        disabled={!hasValue || isDisabled}
        onClick={handleClear}
      >
        <span>Clear</span>
      </button>
    </div>
  );
}

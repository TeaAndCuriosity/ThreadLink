import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDownIcon } from "./WinIcons";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
}

interface CustomSelectProps<T extends string = string> {
  id?: string;
  label?: string;
  ariaLabel?: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  menuAlign?: "left" | "right";
  menuPlacement?: "down" | "up";
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export default function CustomSelect<T extends string = string>({
  id,
  label,
  ariaLabel,
  value,
  options,
  onChange,
  className = "",
  menuAlign = "left",
  menuPlacement = "down",
  disabled = false,
  onOpenChange,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState<number>(() =>
    Math.max(0, options.findIndex((o) => o.value === value)),
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  const listId = useId();
  const [menuPos, setMenuPos] = useState<React.CSSProperties>({});

  const selectedOption =
    options.find((o) => o.value === value) ?? options[0] ?? null;

  const computeMenuPosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 42;
    const preferUp =
      menuPlacement === "up" || (spaceBelow < 150 && spaceAbove > spaceBelow);
    const maxH = Math.max(
      96,
      Math.min(260, preferUp ? spaceAbove : spaceBelow),
    );
    const style: React.CSSProperties = {
      position: "fixed",
      minWidth: rect.width,
      maxWidth: Math.min(420, window.innerWidth - 16),
      maxHeight: maxH,
      zIndex: 9999,
    };
    if (menuAlign === "right") {
      style.right = Math.max(8, window.innerWidth - rect.right);
      style.left = "auto";
    } else {
      style.left = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - Math.max(rect.width, 180) - 8),
      );
      style.right = "auto";
    }
    if (preferUp) {
      style.bottom = window.innerHeight - rect.top + 4;
      style.top = "auto";
    } else {
      style.top = rect.bottom + 4;
      style.bottom = "auto";
    }
    setMenuPos(style);
  }, [menuAlign, menuPlacement]);

  const setOpenState = useCallback(
    (next: boolean) => {
      if (disabled && next) return;
      if (openRef.current === next) return;
      if (next) computeMenuPosition();
      openRef.current = next;
      setOpen(next);
      onOpenChange?.(next);
    },
    [disabled, computeMenuPosition, onOpenChange],
  );

  useEffect(() => {
    if (!open) return;
    computeMenuPosition();
    const idx = options.findIndex((o) => o.value === value);
    setHighlightedIdx(idx >= 0 ? idx : 0);

    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenState(false);
      }
    };
    const handleBlur = () => setOpenState(false);
    const handleViewportChange = () => computeMenuPosition();
    const handleScroll = (e: Event) => {
      if (
        menuRef.current &&
        e.target instanceof Node &&
        menuRef.current.contains(e.target)
      ) {
        return;
      }
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const scrollerRect =
        e.target instanceof HTMLElement
          ? e.target.getBoundingClientRect()
          : null;
      if (
        rect.bottom <= 40 ||
        rect.top >= window.innerHeight - 4 ||
        (scrollerRect &&
          (rect.top < scrollerRect.top - 2 ||
            rect.bottom > scrollerRect.bottom + 2))
      ) {
        setOpenState(false);
        return;
      }
      computeMenuPosition();
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open, options, value, setOpenState, computeMenuPosition]);

  const handleSelect = (optValue: T) => {
    onChange(optValue);
    setOpenState(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "Enter" ||
        e.key === " "
      ) {
        e.preventDefault();
        setOpenState(true);
      }
      return;
    }

    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      setOpenState(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % Math.max(1, options.length));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIdx(
        (prev) =>
          (prev - 1 + Math.max(1, options.length)) %
          Math.max(1, options.length),
      );
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const target = options[highlightedIdx];
      if (target) handleSelect(target.value);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`custom-select ${label ? "has-float-label" : ""} ${open ? "is-open" : ""} ${disabled ? "is-disabled" : ""} ${className}`.trim()}
    >
      {label && <span className="win-select-label">{label}</span>}
      <button
        id={id}
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        disabled={disabled}
        className="custom-select-trigger"
        onClick={() => setOpenState(!open)}
        onKeyDown={handleKeyDown}
      >
        <span className="custom-select-value">
          {selectedOption?.label ?? ""}
        </span>
        <ChevronDownIcon className="win-icon-sm custom-select-chevron" />
      </button>

      {open && (
        <div
          ref={menuRef}
          id={listId}
          role="listbox"
          className="custom-select-menu"
          style={menuPos}
        >
          {options.map((opt, idx) => {
            const selected = opt.value === value;
            const highlighted = idx === highlightedIdx;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                className={`custom-select-option ${selected ? "is-selected" : ""} ${highlighted ? "is-highlighted" : ""}`}
                onMouseEnter={() => setHighlightedIdx(idx)}
                onClick={() => handleSelect(opt.value)}
              >
                <span className="custom-select-option-label">{opt.label}</span>
                {opt.hint && (
                  <span className="custom-select-option-hint">
                    {opt.hint}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

import { CheckmarkRegular } from "@fluentui/react-icons";

interface FluentCheckboxProps {
  checked: boolean;
  size?: "md" | "sm";
}

/** Windows 11 styled square checkbox using Fluent CheckmarkRegular */
export default function FluentCheckbox({ checked, size = "md" }: FluentCheckboxProps) {
  return (
    <span
      className={`tl-fluent-box ${size === "sm" ? "is-sm" : "is-md"} ${
        checked ? "is-checked" : ""
      }`}
      aria-hidden="true"
    >
      {checked && <CheckmarkRegular />}
    </span>
  );
}

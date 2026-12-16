import { useId } from "react";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

/**
 * Thread Link — Fluent Orbital Halo (#14) brand mark.
 * Automatically adapts its Windows 11 diagonal gradient to the active app accent color.
 */
export default function BrandLogo({ size = 24, className }: BrandLogoProps) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="2"
          y1="2"
          x2="30"
          y2="30"
          gradientUnits="userSpaceOnUse"
        >
          <stop
            offset="0%"
            style={{ stopColor: "var(--brand-grad-start, #2568e8)" }}
          />
          <stop
            offset="100%"
            style={{ stopColor: "var(--brand-grad-end, #1251ca)" }}
          />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
      <circle
        cx="16"
        cy="16"
        r="10.8"
        stroke="#ffffff"
        strokeWidth="1.4"
        strokeOpacity="0.28"
      />
      <path
        d="M20.8 10C20.8 13.6 16 13.2 16 16.8"
        stroke="#ffffff"
        strokeWidth="2.25"
        strokeLinecap="round"
        opacity="0.62"
      />
      <path
        d="M11.2 10C11.2 13.6 16 13.2 16 16.8V22"
        stroke="#ffffff"
        strokeWidth="2.25"
        strokeLinecap="round"
      />
      <path
        d="M12.4 18.6L16 22.2L19.6 18.6"
        stroke="#ffffff"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

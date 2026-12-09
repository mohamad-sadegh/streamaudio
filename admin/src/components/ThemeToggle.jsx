import { themeModeLabel } from "../theme.js";
import { useTheme } from "../hooks/useTheme.jsx";

function ThemeIcon({ mode }) {
  if (mode === "light") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className="theme-icon">
        <circle cx="12" cy="12" r="4" fill="currentColor" />
        <path
          d="M12 2v2.2M12 19.8V22M4.93 4.93l1.56 1.56M17.51 17.51l1.56 1.56M2 12h2.2M19.8 12H22M4.93 19.07l1.56-1.56M17.51 6.49l1.56-1.56"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (mode === "dark") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className="theme-icon">
        <path
          d="M16.5 3.5A8.5 8.5 0 1 0 20.5 14.2 7 7 0 0 1 16.5 3.5Z"
          fill="currentColor"
        />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="theme-icon">
      <circle
        cx="12"
        cy="12"
        r="8.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path d="M12 3.75v16.5A8.25 8.25 0 0 0 12 3.75Z" fill="currentColor" />
    </svg>
  );
}

export default function ThemeToggle({
  className = "ghost",
  iconOnly = false,
}) {
  const { mode, cycleTheme } = useTheme();
  const label = `تم: ${themeModeLabel(mode)}`;

  return (
    <button
      type="button"
      className={className}
      onClick={cycleTheme}
      aria-label={label}
      title={label}
    >
      {iconOnly ? <ThemeIcon mode={mode} /> : label}
    </button>
  );
}

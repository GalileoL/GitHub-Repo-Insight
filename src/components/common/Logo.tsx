/** A rising commit history drawn in contribution squares. Keep in sync with public/favicon.svg. */
export function Logo({ className = 'size-5' }: { className?: string }) {
  return (
    <svg className={`text-accent ${className}`} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <rect x="1" y="13.5" width="5" height="5" rx="1.25" />
      <rect x="7.5" y="13.5" width="5" height="5" rx="1.25" />
      <rect x="7.5" y="7" width="5" height="5" rx="1.25" />
      <rect x="14" y="13.5" width="5" height="5" rx="1.25" />
      <rect x="14" y="7" width="5" height="5" rx="1.25" />
      <rect x="14" y="0.5" width="5" height="5" rx="1.25" />
    </svg>
  );
}

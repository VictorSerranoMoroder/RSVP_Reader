export default function Logo({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="logo">
      <rect width="64" height="64" rx="16" fill="var(--text)" />
      <rect x="30.5" y="10" width="3" height="9" rx="1.5" fill="var(--accent)" />
      <rect x="30.5" y="45" width="3" height="9" rx="1.5" fill="var(--accent)" />
      <text x="32" y="41" textAnchor="middle" fontFamily="Inter, system-ui, sans-serif" fontWeight="700" fontSize="24" fill="var(--background)">
        r<tspan fill="var(--accent)">e</tspan>ad
      </text>
    </svg>
  );
}

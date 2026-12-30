// Monogram crest: double brass ring around an italic M.
export default function Crest({ size = 56 }) {
  return (
    <svg className="crest" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="30" fill="none" stroke="currentColor" strokeWidth="1" />
      <circle cx="32" cy="32" r="26.5" fill="none" stroke="currentColor" strokeWidth="0.5" opacity="0.7" />
      <path d="M32 2.5v4 M32 57.5v4 M2.5 32h4 M57.5 32h4" stroke="currentColor" strokeWidth="0.75" opacity="0.6" />
      <text x="32" y="42.5" textAnchor="middle" fontSize="30" fontStyle="italic" fontWeight="600" fill="currentColor">
        M
      </text>
    </svg>
  );
}

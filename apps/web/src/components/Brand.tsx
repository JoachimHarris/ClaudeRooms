// The ClaudeRooms brand mark + wordmark (ADR-0012). The mark is a rounded
// "room" tile with a chat tail (collaboration) and a four-point spark (Claude),
// drawn in a fixed violet gradient so the logo reads the same in light and
// dark. Not Anthropic branding. Pure presentation — no room data.

let gradientSeq = 0;

export function BrandMark({ size = 28 }: { size?: number }) {
  // Unique gradient id per instance so multiple marks on one page never clash.
  const id = `cr-mark-${(gradientSeq += 1)}`;
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role="img"
      aria-label="ClaudeRooms"
      focusable="false"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8f6cff" />
          <stop offset="1" stopColor="#5b3fd6" />
        </linearGradient>
      </defs>
      {/* The room tile + a small chat tail at the bottom-left. */}
      <path
        d="M9 3h14a6 6 0 0 1 6 6v11a6 6 0 0 1-6 6h-6l-7 5v-5H9a6 6 0 0 1-6-6V9a6 6 0 0 1 6-6z"
        fill={`url(#${id})`}
      />
      {/* Claude spark. */}
      <path
        d="M16 8c.9 3.3 2.1 4.5 5.4 5.4-3.3.9-4.5 2.1-5.4 5.4-.9-3.3-2.1-4.5-5.4-5.4 3.3-.9 4.5-2.1 5.4-5.4z"
        fill="#ffffff"
      />
    </svg>
  );
}

export function Wordmark({ size = 18 }: { size?: number }) {
  return (
    <span className="brand">
      <BrandMark size={Math.round(size * 1.45)} />
      <span className="brand-word" style={{ fontSize: `${size}px` }}>
        Claude<span className="brand-word-accent">Rooms</span>
      </span>
    </span>
  );
}

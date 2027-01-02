/**
 * The QWED mark, drawn in the current colour (the cobalt accent in the brand
 * tile). Each stroke has pathLength 1, so the login page can draw it in.
 */
export function Mark({ width = 28 }: Readonly<{ width?: number }>) {
  return (
    <svg viewBox="0 0 80 64" width={width} height={(width * 64) / 80} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 32 L13 32" strokeWidth="7" pathLength={1} />
        <path d="M67 32 L78 32" strokeWidth="7" pathLength={1} />
        <circle cx="40" cy="32" r="26" strokeWidth="5" pathLength={1} />
        <path
          d="M22 24 C28 14 40 10 50 14 M20 34 C24 22 38 16 52 20 M24 44 C26 32 40 24 56 28 M34 52 C32 42 44 34 60 38"
          strokeWidth="4"
          pathLength={1}
        />
      </g>
    </svg>
  );
}

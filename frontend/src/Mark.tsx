/** The Fernway mark: a fern frond that reads as a ridge line. */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M10 18V3M10 7 6.5 4.5M10 7l3.5-2.5M10 11.5 4.5 8M10 11.5 15.5 8M10 16l-7-4.5M10 16l7-4.5" />
    </svg>
  );
}

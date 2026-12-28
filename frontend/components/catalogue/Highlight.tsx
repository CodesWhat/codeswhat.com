/**
 * A heading's highlighted words. The stylesheet lifts the inner span above the highlight, so a
 * second line's highlight can't paint over the letters on the line above.
 */
export function Highlight({ children }: { children: React.ReactNode }) {
  return (
    <em>
      <span>{children}</span>
    </em>
  );
}

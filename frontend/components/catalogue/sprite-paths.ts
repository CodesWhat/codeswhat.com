/**
 * Whole-pixel SVG paths for a row-string sprite, one path per colour. Each row is run-length
 * encoded: a run of the same glyph becomes one `M{x} {y}h{n}v1h-{n}z` rectangle. "." is clear,
 * and a glyph with no colour in the palette is skipped. Keys keep first-painted order.
 */
export function spritePaths(
  rows: readonly string[],
  colors: Record<string, string | undefined>,
): Map<string, string> {
  const paths = new Map<string, string>();
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      let end = x + 1;
      // Stryker disable next-line ConditionalExpression,EqualityOperator: row[row.length] is undefined, which never equals a glyph, so the bound check is redundant
      while (end < row.length && row[end] === ch) end++;
      if (ch !== "." && colors[ch]) {
        paths.set(ch, `${paths.get(ch) ?? ""}M${x} ${y}h${end - x}v1h-${end - x}z`);
      }
      x = end;
    }
  });
  return paths;
}

/** The art-pixel size in CSS pixels: with `fit`, the largest whole scale that keeps `setMax` art pixels inside `fit`, never below 1; otherwise `scale`. */
export function spriteScale(fit: number | undefined, scale: number, setMax: number): number {
  return fit ? Math.max(1, Math.floor(fit / setMax)) : scale;
}

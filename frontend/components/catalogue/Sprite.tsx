import { createHash } from "node:crypto";
import { spriteScale } from "./sprite-paths.ts";
import { SPRITES } from "./sprites";

/** Longest side across the whole set, so one integer scale fits every sprite and they all share an art-pixel size. */
const SET_MAX = Math.max(
  ...Object.values(SPRITES).flatMap((a) => [a.rows.length, ...a.rows.map((r) => r.length)]),
);

export function Sprite({
  slug,
  scale,
  fit,
  label,
  decorative = false,
  className,
}: {
  slug: string;
  scale: number;
  /** when set, the largest whole-number scale that keeps the biggest sprite in the set inside a fit x fit box, so every sprite uses the same scale */
  fit?: number;
  label: string;
  decorative?: boolean;
  className?: string;
}) {
  const art = SPRITES[slug];
  if (!art) throw new Error(`no sprite for ${slug}`);
  const version = createHash("sha256").update(JSON.stringify(art)).digest("hex").slice(0, 12);
  const w = Math.max(...art.rows.map((r) => r.length));
  const h = art.rows.length;
  const px = spriteScale(fit, scale, SET_MAX);
  return (
    // biome-ignore lint/performance/noImgElement: these tiny native-resolution sprites must keep hard pixel edges
    <img
      src={`/sprites/${slug}.png?v=${version}`}
      width={w * px}
      height={h * px}
      alt={decorative ? "" : label}
      className={className}
      style={{ maxWidth: "100%", height: "auto", imageRendering: "pixelated" }}
    />
  );
}

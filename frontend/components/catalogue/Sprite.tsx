import { readFileSync } from "node:fs";
import { PROJECT_SLUGS } from "@/lib/project-slugs";
import { spritePath, spriteWidths } from "./sprite-paths";

const ORIGINAL_WIDTH = 1254;

const sources = new Map(
  ["coin", ...PROJECT_SLUGS].map((slug) => {
    const src = spritePath(slug, readFileSync(`public/sprites/${slug}.webp`));
    const variants = spriteWidths(slug).map((width) => ({
      width,
      url: spritePath(slug, readFileSync(`public/sprites/${slug}-${width}.webp`), width),
    }));
    return [slug, { src, candidates: [...variants, { width: ORIGINAL_WIDTH, url: src }] }];
  }),
);

export function Sprite({
  slug,
  size,
  label,
  decorative = false,
  className,
  priority,
}: {
  slug: string;
  size: number;
  label: string;
  decorative?: boolean;
  className?: string;
  // "eager" for the first screen, "high" for the page's largest paint. Otherwise lazy.
  priority?: "eager" | "high";
}) {
  const source = sources.get(slug);
  if (!source) throw new Error(`no sprite for ${slug}`);
  // At 2x, Chrome takes the candidate below what it needs when that one is nearer
  // by ratio. Leaving out copies under twice the display size stops that.
  const srcSet = source.candidates
    .filter(({ width }) => width >= size * 2)
    .map(({ width, url }) => `${url} ${width}w`)
    .join(", ");
  return (
    // biome-ignore lint/performance/noImgElement: srcSet serves our own pre-sized WebPs
    <img
      src={source.src}
      srcSet={srcSet}
      sizes={`${size}px`}
      width={size}
      height={size}
      alt={decorative ? "" : label}
      className={className}
      loading={priority ? undefined : "lazy"}
      decoding={priority ? undefined : "async"}
      fetchPriority={priority === "high" ? "high" : undefined}
      style={{ maxWidth: "100%", height: "auto" }}
    />
  );
}

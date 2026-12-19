import { readFileSync } from "node:fs";
import { PROJECT_SLUGS } from "@/lib/project-slugs";
import { spritePath } from "./sprite-paths";

const sources = new Map<string, string>(
  ["coin", ...PROJECT_SLUGS].map((slug) => [
    slug,
    spritePath(slug, readFileSync(`public/sprites/${slug}.webp`)),
  ]),
);

export function Sprite({
  slug,
  size,
  label,
  decorative = false,
  className,
}: {
  slug: string;
  size: number;
  label: string;
  decorative?: boolean;
  className?: string;
}) {
  const src = sources.get(slug);
  if (!src) throw new Error(`no sprite for ${slug}`);
  return (
    // biome-ignore lint/performance/noImgElement: reuse the full-resolution WebP at every display size
    <img
      src={src}
      width={size}
      height={size}
      alt={decorative ? "" : label}
      className={className}
      style={{ maxWidth: "100%", height: "auto" }}
    />
  );
}

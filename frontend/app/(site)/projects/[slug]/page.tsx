import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import styles from "@/components/catalogue/catalogue.module.css";
import { Highlight } from "@/components/catalogue/Highlight";
import { Sprite } from "@/components/catalogue/Sprite";
import { SupportLink } from "@/components/catalogue/SupportLink";
import { shotPath } from "@/components/catalogue/shot-path";
import { TrackedCtaLink } from "@/components/catalogue/TrackedCtaLink";
import { type ExcerptPart, excerptParagraph, excerptSteps } from "@/lib/excerpt-markdown";
import { projectDescription, projectTitle } from "@/lib/project-meta";
import { projectPageJsonLd, serializeJsonLd } from "@/lib/project-schema";
import { SCREENSHOTS } from "@/lib/screenshots";
import { BASE_URL, SITE_CONFIG } from "@/lib/site-config";
import { SPECIMEN_EXAMPLES, type SpecimenExample } from "@/lib/specimen-examples";
import { bySlug, helpFor, SPECIMENS } from "@/lib/specimens";
import { SYSTEMA } from "@/lib/support";

function Inline({ parts }: { parts: ExcerptPart[] }) {
  return parts.map((part, i) => {
    // The parts come from a fixed string, so their order never changes.
    const key = `${i}-${part.text}`;
    if (part.type === "bold") return <strong key={key}>{part.text}</strong>;
    if (part.type === "link")
      return (
        <a key={key} href={part.href}>
          {part.text}
        </a>
      );
    return part.text;
  });
}

function Excerpt({ excerpt, format }: Pick<SpecimenExample, "excerpt" | "format">) {
  if (format === "steps")
    return (
      <ol className={`${styles.example} ${styles.exampleSteps}`}>
        {excerptSteps(excerpt).map((parts, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in README order
          <li key={i}>
            <Inline parts={parts} />
          </li>
        ))}
      </ol>
    );
  if (format === "paragraph")
    return (
      <p className={styles.example}>
        <Inline parts={excerptParagraph(excerpt)} />
      </p>
    );
  return (
    <pre className={styles.example}>
      <code>{excerpt}</code>
    </pre>
  );
}

export const dynamicParams = false;

export function generateStaticParams() {
  return SPECIMENS.map((s) => ({ slug: s.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const s = bySlug((await params).slug);
  if (!s) return {};
  const title = projectTitle(s, SITE_CONFIG.name);
  const description = projectDescription(s);
  const image = {
    url: `/og/${s.slug}.png`,
    width: 1200,
    height: 630,
    alt: `${s.name}, ${s.latin}: ${s.tagline}`,
  };
  return {
    title,
    description,
    alternates: { canonical: `/projects/${s.slug}` },
    openGraph: {
      title,
      description,
      url: `${BASE_URL}/projects/${s.slug}`,
      siteName: SITE_CONFIG.name,
      type: "website",
      images: [image],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function SpecimenPage({ params }: { params: Promise<{ slug: string }> }) {
  const s = bySlug((await params).slug);
  if (!s) notFound();
  const example = SPECIMEN_EXAMPLES[s.slug];
  const shot = SCREENSHOTS[s.slug];
  const help = helpFor(s);
  const i = SPECIMENS.findIndex((x) => x.slug === s.slug);
  const prev = SPECIMENS[(i + SPECIMENS.length - 1) % SPECIMENS.length];
  const next = SPECIMENS[(i + 1) % SPECIMENS.length];

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(projectPageJsonLd(s)) }}
      />
      <main id="main" className={styles.main}>
        <Link href="/#specimens" className={styles.crumb}>
          ← All specimens
        </Link>

        <section className={styles.detailHero} aria-labelledby="spec-title">
          <div className={styles.portraitBig}>
            <Sprite slug={s.slug} size={320} label={s.alt} priority="high" />
          </div>
          <div>
            <p className={styles.eyebrow}>
              Plate {s.no} · {s.kind}
            </p>
            <h1 id="spec-title" className={`${styles.display} ${styles.detailName}`}>
              <Highlight>{s.name}</Highlight>
            </h1>
            <p className={styles.detailLatin}>{s.latin}</p>
            <p className={styles.lede}>{s.about}</p>
            {s.comingSoon ? <p className={styles.chip}>Coming soon</p> : null}
            {s.retired ? (
              <p className={`${styles.chip} ${styles.chipLabel}`}>No longer updated</p>
            ) : null}
            <ul className={styles.metaRow} aria-label="License, language and type">
              <li>{s.license}</li>
              <li>{s.language}</li>
              <li>{s.kind}</li>
            </ul>
            {s.site || s.repo || s.docs ? (
              <div className={styles.actions}>
                {s.site ? (
                  <TrackedCtaLink
                    ctaId={`project_${s.slug}`}
                    placement="projects"
                    className={styles.btnLime}
                    href={s.site}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {s.site.startsWith("https://apps.apple.com/")
                      ? "Get it on the App Store"
                      : "Visit the site"}
                    <span className={styles.srOnly}> (opens in a new tab)</span>
                  </TrackedCtaLink>
                ) : null}
                {s.repo ? (
                  <a
                    className={s.site ? styles.btnLine : styles.btnLime}
                    href={s.repo}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Repository
                    <span className={styles.srOnly}> (opens in a new tab)</span>
                  </a>
                ) : null}
                {s.repo ? (
                  <a
                    className={styles.btnLine}
                    href={`${s.repo}/releases`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Releases
                    <span className={styles.srOnly}> (opens in a new tab)</span>
                  </a>
                ) : null}
                {s.docs ? (
                  <a
                    className={styles.btnLine}
                    href={s.docs}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Docs
                    <span className={styles.srOnly}> (opens in a new tab)</span>
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>

        {shot ? (
          <div className={shot.wideOnly ? `${styles.shot} ${styles.shotWideOnly}` : styles.shot}>
            <div className={styles.shotFrame}>
              {shot.original ? (
                <Image
                  src={shot.original.src}
                  width={shot.original.width}
                  height={shot.height}
                  alt={shot.alt}
                  sizes="(min-width: 1080px) 1000px, 100vw"
                />
              ) : (
                // biome-ignore lint/performance/noImgElement: both responsive WebPs are prebuilt
                <img
                  src={shotPath(s.slug, 1600)}
                  srcSet={`${shotPath(s.slug, 800)} 800w, ${shotPath(s.slug, 1600)} 1600w`}
                  // Phones get 60vw, not 100vw, so a 3x screen takes the 800px file. That's still 2x.
                  sizes="(min-width: 1080px) 1000px, (max-width: 600px) 60vw, 100vw"
                  width={1600}
                  height={shot.height}
                  alt={shot.alt}
                  loading="lazy"
                  decoding="async"
                />
              )}
              {shot.wideOnly ? null : (
                <a
                  className={styles.shotFull}
                  href={shot.original?.src ?? shotPath(s.slug, 1600)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open full size
                  <span className={styles.srOnly}> (opens in a new tab)</span>
                </a>
              )}
            </div>
          </div>
        ) : null}

        <section className={styles.notesSection} aria-labelledby="notes-title">
          <header>
            <p className={styles.eyebrow}>Field notes</p>
            <h2 id="notes-title" className={styles.h2}>
              What to <Highlight>look for.</Highlight>
            </h2>
          </header>
          <dl className={styles.specs}>
            <div>
              <dt>Habitat</dt>
              <dd>{s.habitat}</dd>
            </div>
            <div>
              <dt>Diet</dt>
              <dd>{s.diet}</dd>
            </div>
            <div>
              <dt>Temperament</dt>
              <dd>{s.temperament}</dd>
            </div>
            <div>
              <dt>Marks</dt>
              <dd>{s.marks}</dd>
            </div>
            <div>
              <dt>Handling</dt>
              <dd>{s.handling}</dd>
            </div>
            {s.runsOn ? (
              <div>
                <dt>Runs on</dt>
                <dd>{s.runsOn}</dd>
              </div>
            ) : null}
            <div>
              <dt>Help</dt>
              <dd>
                {help.note ? `${help.note} ` : null}
                <a href={help.href}>{help.label}</a>
              </dd>
            </div>
            {example ? (
              <div>
                <dt>Specimen in use</dt>
                <dd>
                  {example.install ? (
                    <pre className={styles.example}>
                      <code>{example.install}</code>
                    </pre>
                  ) : null}
                  <Excerpt excerpt={example.excerpt} format={example.format} />
                  <p className={styles.exampleSource}>
                    README excerpt · <a href={example.sourceUrl}>Read the full README</a>
                  </p>
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        {!s.comingSoon && !s.retired && s.license !== "All rights reserved" ? (
          <div className={styles.upkeep}>
            <strong>Upkeep</strong>
            {s.slug === "systema-machinae" ? (
              <>
                <span>Takes support on its own page.</span>
                <SupportLink
                  href={SYSTEMA.supportUrl}
                  ctaId="support_systema"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Its support page
                  <span className={styles.srOnly}> (opens in a new tab)</span>
                </SupportLink>
              </>
            ) : (
              <>
                <span>Funded from the shared pool.</span>
                <Link href="/support">Support</Link>
              </>
            )}
          </div>
        ) : null}

        <nav className={styles.pager} aria-label="More specimens">
          <Link href={`/projects/${prev.slug}`}>
            <small>Previous</small>
            <span>{prev.name}</span>
          </Link>
          <Link href={`/projects/${next.slug}`} className={styles.pagerNext}>
            <small>Next</small>
            <span>{next.name}</span>
          </Link>
        </nav>
      </main>
    </>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import styles from "@/components/catalogue/catalogue.module.css";
import { Highlight } from "@/components/catalogue/Highlight";
import { Sprite } from "@/components/catalogue/Sprite";
import { SupportLink } from "@/components/catalogue/SupportLink";
import { shotPath } from "@/components/catalogue/shot-path";
import { TrackedCtaLink } from "@/components/catalogue/TrackedCtaLink";
import { homepageJsonLd, serializeJsonLd } from "@/lib/project-schema";
import { SCREENSHOTS } from "@/lib/screenshots";
import { BASE_URL, OG_IMAGE, SITE_CONFIG } from "@/lib/site-config";
import { SERVICES, SPECIMENS } from "@/lib/specimens";
import { GITHUB_SPONSORS_URL } from "@/lib/support";

const title = `${SITE_CONFIG.name}: ${SITE_CONFIG.tagline}`;

export const metadata: Metadata = {
  title,
  description: SITE_CONFIG.description,
  alternates: { canonical: "/" },
  openGraph: {
    title,
    description: SITE_CONFIG.description,
    url: BASE_URL,
    siteName: SITE_CONFIG.name,
    type: "website",
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description: SITE_CONFIG.description,
    images: [OG_IMAGE],
  },
};

const examples = [
  {
    slug: "drydock",
    name: "Drydock",
    title: "Which containers need an update?",
    body: "Checking image tags by hand gets old fast. I built a self-hosted dashboard that compares running containers with their registries and flags updates in one place.",
  },
  {
    slug: "mouthtype",
    name: "Mouthtype",
    title: "Dictation that stays on your Mac",
    body: "I wanted to dictate into the app I was already using. Mouthtype listens while you hold a key, transcribes locally and puts the words at your cursor.",
  },
];

export default function Home() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(homepageJsonLd) }}
      />
      <main id="main" className={styles.main}>
        <section className={styles.hero} aria-labelledby="hero-title">
          <p className={styles.eyebrow}>Scott Benson · Independent developer</p>
          <h1 id="hero-title" className={styles.display}>
            <Highlight>Small, sharp</Highlight> tools
            <br /> for developers,
            <br /> home servers
            <br /> and Macs.
          </h1>

          <figure className={styles.figure} aria-label="The collection">
            <div className={styles.figureGrid}>
              {SPECIMENS.map((s) => (
                <a
                  key={s.slug}
                  className={styles.figureLink}
                  href={`#plate-${s.slug}`}
                  aria-label={s.name}
                >
                  <Sprite slug={s.slug} size={72} label={s.alt} decorative priority="eager" />
                  <span className={styles.figureName} aria-hidden="true">
                    {s.name}
                  </span>
                </a>
              ))}
            </div>
            <figcaption className={styles.figureCap}>
              <b>Fig. 1</b>
              Pick a specimen to jump to its field notes.
            </figcaption>
          </figure>

          <div className={styles.heroCopy}>
            <p className={styles.lede}>
              I build open-source tools, Mac apps and the occasional game with a crew of coding
              agents. I also take on one client project at a time.
            </p>
            <div className={styles.actions}>
              <a className={styles.btnLime} href="#specimens">
                Meet the specimens
              </a>
              <a className={styles.btnLine} href="#services">
                Work with me
              </a>
            </div>
          </div>
        </section>

        <section id="specimens" className={styles.section} aria-labelledby="specimens-title">
          <header className={styles.sectionHead}>
            <p className={styles.eyebrow}>Section I</p>
            <h2 id="specimens-title" className={styles.h2}>
              The specimens, <Highlight>filed and labelled.</Highlight>
            </h2>
            <p className={styles.sectionLede}>
              {SPECIMENS.length} projects, from Docker tools to an iPhone dungeon crawler. The
              software is real. The Latin is approximate.
            </p>
          </header>

          <ul className={styles.plates}>
            {SPECIMENS.map((specimen, i) => (
              <li key={specimen.slug}>
                <article className={styles.plate} aria-labelledby={`plate-${specimen.slug}`}>
                  <div className={styles.portrait}>
                    <Sprite slug={specimen.slug} size={i === 0 ? 284 : 144} label={specimen.alt} />
                  </div>
                  <div className={styles.plateBody}>
                    <p className={styles.plateNo}>
                      Plate {specimen.no} · {specimen.kind}
                    </p>
                    <h3 id={`plate-${specimen.slug}`} className={styles.plateName}>
                      <Link href={`/projects/${specimen.slug}`}>{specimen.name}</Link>
                    </h3>
                    <p className={styles.summary}>{specimen.summary}</p>
                    <p className={styles.latin}>{specimen.latin}</p>
                    <dl className={styles.field}>
                      <div>
                        <dt>Habitat</dt>
                        <dd>{specimen.habitat}</dd>
                      </div>
                      <div>
                        <dt>Diet</dt>
                        <dd>{specimen.diet}</dd>
                      </div>
                      <div>
                        <dt>Temperament</dt>
                        <dd>{specimen.temperament}</dd>
                      </div>
                    </dl>
                    <div className={styles.plateFoot}>
                      <span className={styles.chip}>
                        {specimen.comingSoon
                          ? "Coming soon"
                          : specimen.retired
                            ? "No longer updated"
                            : `${specimen.license} · ${specimen.language}`}
                      </span>
                      <div className={styles.plateLinks}>
                        <Link href={`/projects/${specimen.slug}`}>Field notes</Link>
                        {specimen.site ? (
                          <TrackedCtaLink
                            ctaId={`project_${specimen.slug}`}
                            placement="projects"
                            href={specimen.site}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Visit
                            <span className={styles.srOnly}>
                              {" "}
                              {specimen.name} (opens in a new tab)
                            </span>
                          </TrackedCtaLink>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </article>
              </li>
            ))}
            <li className={styles.plateNote}>
              <aside className={styles.dotCard} aria-label="Commissions note">
                <p className={styles.eyebrow}>Commissions</p>
                <p className={styles.dotCardBig}>Taken on, one at a time.</p>
              </aside>
            </li>
          </ul>
        </section>

        <section id="services" className={styles.section} aria-labelledby="services-title">
          <header className={`${styles.sectionHead} ${styles.headRow}`}>
            <div>
              <p className={styles.eyebrow}>Section II</p>
              <h2 id="services-title" className={styles.h2}>
                Have a project <Highlight>in mind?</Highlight>
              </h2>
              <p className={styles.sectionLede}>
                Here are two of my own projects. They’re good examples of the kind of work you can
                hire me for.
              </p>
            </div>
            <aside className={`${styles.dotCard} ${styles.headNote}`} aria-label="Commissions note">
              <p className={styles.eyebrow}>Commissions</p>
              <p className={styles.dotCardBig}>Taken on, one at a time.</p>
            </aside>
          </header>
          <div className={styles.examples}>
            {examples.map(({ slug, name, title, body }, i) => (
              <article key={slug}>
                <Link href={`/projects/${slug}`}>
                  {/* biome-ignore lint/performance/noImgElement: the screenshots are already sized WebP files */}
                  <img
                    src={shotPath(slug, 800)}
                    alt={SCREENSHOTS[slug]?.alt ?? name}
                    loading="lazy"
                    decoding="async"
                    width="800"
                    height="556"
                  />
                </Link>
                <p className={styles.eyebrow}>
                  Build 0{i + 1} · {name}
                </p>
                <h3>{title}</h3>
                <p>{body}</p>
                <Link href={`/projects/${slug}`}>Explore {name}</Link>
              </article>
            ))}
          </div>
          <ol className={styles.services}>
            {SERVICES.map((service, i) => (
              <li key={service.title}>
                <span className={styles.bigNo} aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3 className={styles.h3}>{service.title}</h3>
                <p>{service.body}</p>
              </li>
            ))}
          </ol>
          <div className={styles.actions}>
            <TrackedCtaLink
              placement="services"
              ctaId="contact_email"
              className={styles.btnLime}
              href="mailto:hello@codeswhat.com"
            >
              Tell me what you need help with
            </TrackedCtaLink>
          </div>
        </section>

        <section id="upkeep" className={styles.section} aria-labelledby="upkeep-title">
          <div className={styles.fund}>
            <div>
              <p className={styles.eyebrow}>Section III</p>
              <h2 id="upkeep-title" className={`${styles.h2} ${styles.h2Small}`}>
                Want to support the work? <Highlight>Here's how.</Highlight>
              </h2>
            </div>
            <div>
              <p className={styles.fundText}>
                If these tools save you time and you'd like to chip in, you can sponsor me on GitHub
                or give by card. Either way it goes toward hosting, domains and CI for the
                open-source projects, monthly or one-time, whatever works for you.
              </p>
              <div className={styles.actions}>
                <SupportLink
                  className={styles.btnLine}
                  href={GITHUB_SPONSORS_URL}
                  ctaId="sponsors_github"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Sponsor on GitHub
                  <span className={styles.srOnly}> (opens in a new tab)</span>
                </SupportLink>
                <Link className={styles.btnLine} href="/support">
                  Other ways to give
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}

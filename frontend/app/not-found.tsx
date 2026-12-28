import type { Metadata } from "next";
import Link from "next/link";
import styles from "@/components/catalogue/catalogue.module.css";
import { Footer } from "@/components/catalogue/Footer";
import { Highlight } from "@/components/catalogue/Highlight";
import { Shell } from "@/components/catalogue/Shell";
import { SITE_CONFIG } from "@/lib/site-config";

export const metadata: Metadata = { title: `Page not found | ${SITE_CONFIG.name}` };

// Unmatched addresses render outside the (site) group, so this brings its own shell.
export default function NotFound() {
  return (
    <Shell>
      <main id="main" className={styles.main}>
        <section className={styles.hero} aria-labelledby="missing-title">
          <div>
            <p className={styles.eyebrow}>404</p>
            <h1 id="missing-title" className={`${styles.display} ${styles.displayMid}`}>
              Nothing filed <Highlight>here.</Highlight>
            </h1>
            <p className={styles.lede}>
              This page doesn't exist, or it moved. Every project is still in the catalogue.
            </p>
            <div className={styles.actions}>
              <Link href="/" className={styles.btnLime}>
                Back to the catalogue
              </Link>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </Shell>
  );
}

import { GITHUB_URL } from "@/lib/site-config";
import styles from "./catalogue.module.css";
import { EmailSignupForm } from "./EmailSignupForm";
import { SponsorsStrip } from "./SponsorsStrip";
import { TrackedCtaLink } from "./TrackedCtaLink";

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerTop}>
        <EmailSignupForm />
        <div className={styles.footerLinks}>
          <TrackedCtaLink
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            placement="footer"
            ctaId="github_org"
          >
            GitHub<span className={styles.srOnly}> (opens in a new tab)</span>
          </TrackedCtaLink>
          <a href="mailto:hello@codeswhat.com">hello@codeswhat.com</a>
        </div>
      </div>
      <SponsorsStrip />
      <p className={styles.wordmark} aria-hidden="true">
        CodesWhat<em>?</em>
      </p>
      <p className={styles.fine}>
        I use cookieless analytics to count visits, selected link clicks and signup outcomes, and to
        measure page speed and errors. The signup form uses Cloudflare Turnstile to filter spam.
      </p>
    </footer>
  );
}

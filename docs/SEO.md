# SEO and analytics

What the site does today, and where each part lives.

## Search

- **Sitemap:** `frontend/app/sitemap.ts` lists the homepage, `/support` and every project
  page. A new project is added automatically from `frontend/lib/project-slugs.ts`.
- **Robots:** `frontend/app/robots.ts` allows everything except `/api/` and the dev-only
  `/studio/` pages.
- **Metadata:** each page sets its own title, description, canonical URL and social image.
- **Structured data:** `frontend/lib/project-schema.ts` builds the JSON-LD for the homepage
  and each project page.
- **For AI crawlers:** `/llms.txt`.
- **Search Console:** the `codeswhat.com` domain is verified and the sitemap is submitted.

When you add a page that isn't a project, add it to the sitemap and give it a canonical URL.

## Analytics

The site uses the shared PostHog project through the `https://e.codeswhat.com` proxy. It's
set up in `frontend/instrumentation-client.ts`, and `frontend/lib/posthog-privacy.ts`
decides what may be sent. Anything not on its list is dropped.

- It sends page views, page leaves, approved button clicks, newsletter signup results, error
  types and web vitals, plus the referring site's domain and a few UTM labels. It never
  sends email addresses, other query strings or page addresses we haven't listed.
- There are no cookies, stored IDs, automatic click tracking or session recordings.
- It loads after the page does, so a visit that ends before then isn't counted.
- Visitors with Do Not Track or Global Privacy Control turned on send nothing, and PostHog
  isn't downloaded for them.

Adding an event means adding it to that list, with tests.

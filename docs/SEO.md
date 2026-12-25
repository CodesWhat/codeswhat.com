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

Campaign names go through the same fixed lists as source and medium. Only
`launch` and `launch-2026` pass as `utm_campaign`, regardless of case. Add new
campaigns to `UTM_CAMPAIGNS` with tests before using them in links.

For production reports, filter to host `codeswhat.com`, site `codeswhat`,
surface `marketing` and schema version 1. Use `path` for the homepage,
`/support` and `/projects/<slug>`. Unknown paths become `/_other`. A
`project_<slug>` click records a visit link activation on the homepage or a
project page. It says nothing about delivery or installation.

The local browser tests intercept analytics requests and use a fixture project.
When you check the live site, add `?utm_source=codeswhat-test` to the address.
Leave that source and preview hosts out of production counts.
After a deployment, check that a fresh pageview reaches the shared project with
matching `path` and `$pathname` and a canonical `$current_url` without a query
or fragment.

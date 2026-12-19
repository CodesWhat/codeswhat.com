# Vercel Deployment Guide

## Production deployment

The existing Vercel project deploys `CodesWhat/codeswhat.com` from `main`, with
`frontend/` as its root directory and Node.js 24. Feature changes merge into
`dev`, then a reviewed promotion advances `main`. Git integration is working;
a local CLI deployment is not the routine production path.

`vercel.json` turns off Git deployments for `dev` (`git.deploymentEnabled`), so
`dev` doesn't deploy and the `dev` to `main` promotion PR gets no Vercel preview
check. Production is the only deployment target: `main` deploys production. Don't
swap this for an Ignored Build Step, because Vercel counts canceled builds against
the same daily deployment limit.

After promotion, confirm the production deployment references the intended
commit. Open the canonical domain and verify the theme toggle changes theme
and persists after reload, the specimen plates render, and `/support` shows its
buy links. Build success and analytics events alone do not establish that client
initialization worked.

Check the live site in a normal browser. Vercel's bot check answers curl and automated
browsers with a 429, so the PostHog response contract can't run against it. With Global
Privacy Control and Do Not Track off, requests to `e.codeswhat.com` should start shortly
after the page finishes loading. With either one on, there shouldn't be any. The page
reads the setting when it loads, so reload after changing it. The console should show no CSP
errors.

CI (`.github/workflows/website.yml`, `tests` job) runs the unit suites, builds with `build:test`,
then runs `test:posthog:browser` against an isolated local production server and
`test:browser:coverage` (Chromium, with a coverage floor on the client components) and
`test:browser:others` (Firefox and WebKit). The response contract starts and
stops its own server, or uses the one at `POSTHOG_BROWSER_BASE_URL`;
it requires a production build made with `npm run build:test`, because `/support` and
the Turnstile widget read their fixtures at build time.

`npm run og` reads the full-resolution WebPs in `public/sprites/` and renders
the share cards in `public/og*` with playwright-core and locally installed
Google Chrome. The build doesn't regenerate the cards. After
`npm ci`, provision Chrome once with `npx playwright-core install chrome` before
running `npm run og`. Installing `playwright-core` alone doesn't install Chrome.

## Rendering and security headers

Every marketing page is prerendered; only `/api/*` runs on demand. There is no
middleware. `next.config.ts` sets the security headers, including a
static CSP whose `script-src` lists a sha256 hash for each inline script. Next writes
per-build inline scripts into every prerendered page (the chunk bootstrap, the Flight
pushes and the theme-init script), so `next.config.ts` ships a placeholder and
`csp-adapter.mjs` fills it during `next build`. Vercel builds through Next's adapter API
and sets `NEXT_ADAPTER_PATH` to its own adapter, so ours takes the `adapterPath` slot,
joins each page's adjacent Flight scripts and hashes the prerendered HTML in
`onBuildComplete`, edits the routing headers and then calls Vercel's hooks. It fails the build if it can't hash.

Keep the CSP's allowed third-party origins narrow. The production browser
regression checks that every page serves the same policy and that scripts and frames
from unapproved origins are blocked. Cache rules and the `/api` no-store header live in `vercel.json`.

## Environment Variables

Add these in your Vercel dashboard under Settings → Environment Variables:

### Site and newsletter configuration

The name and description variables set defaults in `app/layout.tsx`. The homepage
sets its own metadata from `lib/site-config.ts`. EmailOctopus credentials are required
for newsletter delivery and stay server-side.

| Variable                         | Description                                            | Example                        |
| -------------------------------- | ------------------------------------------------------ | ------------------------------ |
| `NEXT_PUBLIC_SITE_NAME`          | Your site name                                         | `CodesWhat?`                   |
| `NEXT_PUBLIC_SITE_DESCRIPTION`   | Site description for SEO                               | `Developer tools and Mac apps` |
| `NEXT_PUBLIC_SITE_URL`           | Your production URL                                    | `https://codeswhat.com`        |
| `EMAILOCTOPUS_API_KEY`           | EmailOctopus API key                                   | `abc123...`                    |
| `EMAILOCTOPUS_LIST_ID`           | EmailOctopus list ID                                   | `123e4567-e89b...`             |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Turnstile widget site key (public, read at build time) | `0x4AAAA...`                   |
| `TURNSTILE_SECRET_KEY`           | Turnstile widget secret key (server-side only)         | `0x4AAAA...`                   |

### Turnstile

`/api/subscribe` requires a Cloudflare Turnstile response and verifies it with
Cloudflare before anything reaches EmailOctopus. Without `TURNSTILE_SECRET_KEY`
the route returns 503 and no signup goes through, so the secret must be set in
every environment that should accept signups. `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
is inlined at build time: set it first, then redeploy so the build picks it up.

The widget's hostname list must include `codeswhat.com` and `www.codeswhat.com`.
Production also checks the hostname Cloudflare reports against those two (plus
the host of `NEXT_PUBLIC_SITE_URL`); other environments skip that check. For
non-production testing, use Cloudflare's test pair (site key
`1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`), which
passes only the dummy response the test site key issues. The script loads when a
visitor first touches the signup form, not on page load.

### Optional Variables

PostHog is configured with three Production-only variables. Leave all three
unset everywhere else so other environments emit no analytics:

| Variable                            | Value                                            |
| ----------------------------------- | ------------------------------------------------ |
| `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` | The public token for `CodesWhat Public Websites` |
| `NEXT_PUBLIC_POSTHOG_HOST`          | `https://e.codeswhat.com`                        |
| `NEXT_PUBLIC_POSTHOG_UI_HOST`       | `https://us.posthog.com`                         |

### Support page

`/support` is prerendered and reads `CODESWHAT_SUPPORT_LINKS` at build time, so changing it needs a redeploy. It is a JSON object mapping tier
id to a Stripe Payment Link. The six ids are `monthly-5`, `monthly-10`,
`monthly-25`, `monthly-100`, `once-10` and `once-50`:

```
CODESWHAT_SUPPORT_LINKS={"monthly-5":"https://buy.stripe.com/...","monthly-10":"https://buy.stripe.com/...","monthly-25":"https://buy.stripe.com/...","monthly-100":"https://buy.stripe.com/...","once-10":"https://buy.stripe.com/...","once-50":"https://buy.stripe.com/..."}
```

Only `https://buy.stripe.com/...` and `https://donate.stripe.com/...` links with a
path and no credentials are accepted. Unknown ids and invalid links are dropped
with a build warning, and any tier without a link renders as "Opening soon".
Set `CODESWHAT_SUPPORT_LINKS` before building; changing it needs a new build and deployment.

## Domain Configuration

1. Go to your Vercel project settings
2. Navigate to "Domains"
3. Add your domain: `codeswhat.com`
4. Follow the DNS configuration instructions

## Build Settings

Security headers are configured in `next.config.ts`.

The `vercel.json` file includes:

- API route configuration
- Function timeouts
- Static-asset caching rules

## Features Configured

- **Security headers** include a content security policy, HSTS, frame denial and content type sniffing prevention. The legacy `X-XSS-Protection` filter is off.
- **API Caching**: Disabled for `/api/*` routes
- **Function Duration**: 10 seconds max for email signup
- **Sitemap**: Next's sitemap route supplies the public page list

## Monitoring

1. Review the shared PostHog project for pageviews, approved CTA clicks, newsletter results, client errors and web vitals.
2. Set up alerts for function errors.

## Troubleshooting

### Environment Variables Not Working

- Ensure variables are added to the correct environment (Production; there are no preview deployments)
- Redeploy after adding variables
- Check for typos in variable names

### Build Failures

- Check build logs in Vercel dashboard
- Ensure Node.js version matches locally (24.x)
- Verify all dependencies are in package.json

### Email Signup Not Working

- New contacts are created as `pending` (double opt-in). Double opt-in must be
  enabled on the EmailOctopus list so the confirmation email goes out;
  otherwise signups sit in Pending.
- `/api/subscribe` rejects requests marked `Sec-Fetch-Site: cross-site` or
  carrying a foreign `Origin` (403), and anything that isn't
  `application/json` (415). Requests with neither header, such as curl, are
  still accepted. The in-memory rate limit is per instance only, keyed on
  `cf-connecting-ip` (else the first `x-forwarded-for` hop).
- Verify EmailOctopus credentials
- A 503 from `/api/subscribe` means `TURNSTILE_SECRET_KEY`,
  `EMAILOCTOPUS_API_KEY` or `EMAILOCTOPUS_LIST_ID` is missing, siteverify
  failed (a network error or timeout, a non-2xx status, or a body that isn't valid
  JSON), or EmailOctopus timed out after 5 seconds or answered 5xx, 401, 403, 404
  or 429. Any other EmailOctopus error (such as a 422) comes back as a 502. A 403 means the verification was rejected. A 422 means the browser sent no
  verification response (a tab left open across a deploy). A blocked widget or script
  stops the form before it calls the API, so it never produces a 422.
- Check function logs in Vercel dashboard
- Ensure API routes are correctly configured

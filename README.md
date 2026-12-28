# CodesWhat website

Public source for [codeswhat.com](https://codeswhat.com), the CodesWhat project
and consulting site. The deployed Next.js application lives in `frontend/`.

## Development

Use Node.js 24. From `frontend/`, install the locked dependencies with `npm ci`
and start the development server with `npm run dev`. CI and Vercel install with
`npm ci --ignore-scripts`, so no dependency can run code at install time there.

Existing checks are `npm run lint`, `npm run type-check`, `npm run test:scene`,
`npm run test:posthog`, `npm run test:support` and `npm run test:subscribe`.
Run `node --test test/workflow.test.mjs` to check the CI workflow.

For a fresh checkout, install the browser builds with
`npx playwright-core install chromium firefox webkit`. The Chromium tests can also
use an existing Google Chrome installation on macOS. Firefox and WebKit need
the builds that match the locked Playwright version.

Run `npm run build:test` before `npm run test:browser` and `npm run test:posthog:browser`.
`test:browser` checks newsletter signup and analytics requests and runs axe on
each page in light and dark mode. `test:posthog:browser` checks the production
HTML and the content security policy for the PostHog proxy.

`build:test` bakes in the support and
Turnstile fixtures the page reads at build time. CI runs `npm run test:browser:coverage`
(Chromium) and `npm run test:browser:others` (Firefox and WebKit); `test:browser:all` runs all
three locally. The coverage run also measures the five `.tsx` client components the c8 floor can't
see, through browser source maps that only `build:test` turns on, and fails if any drops below the
floors in `frontend/scripts/client-coverage-report.mjs`. It uses a temporary local
server and blocks external requests.
The root Lefthook configuration runs staged Biome checks and typechecking at
commit time, plus gitleaks on staged changes when it's installed. Pre-push runs
`qlty check` against `origin/dev` when qlty is installed. Keep those checks enabled.

`npm run check` runs Biome and the typecheck together. `npm run lint:fix` and
`npm run format` fix what Biome can fix on its own. To try a production build
locally, run `npm run build`, then `npm start`.

Changes go through a feature PR into `dev`, followed by a reviewed promotion
from `dev` to `main`. Preserve the same tested content through promotion.
The `Website contracts` workflow checks pull requests and pushes to `dev` and
`main`. The test work runs in a `tests` job inside the digest-pinned Playwright
container. A `reuse` job skips it when the exact tree already passed on a `dev`
push, and the always-run `verify` job is the gate: it's the required check on both `dev`
and `main`, and a PR has to be up to date with its base before it can merge. CodeQL runs on
pushes to `main`, pull requests to `main` and `dev`, and weekly.

The `tests` job runs the scene, PostHog, support and subscribe unit suites through
`npm run test:coverage` in `frontend/`. It fails if line, branch or function coverage of
the testable `.ts` and `.mjs` source drops below the floors in `frontend/.c8rc.json`. Source
no test imports counts as 0%.

The `Mutation testing` workflow runs Stryker on demand only, in one job, against the
PostHog privacy, analytics loading, support, CSP, subscribe, search metadata and sprite path modules. Each target fails below its own floor.
Locally, run `npm run test:mutation` in `frontend/` for all seven, or `npm run test:mutation -- posthog`
for one. Targets and floors live in `frontend/stryker.config.mjs`.

The `Long fuzz` workflow reruns the fast-check property tests at a multiplier from 1 to 2000 that you pick when you run it by hand. Neither workflow is scheduled. To fuzz longer locally, set `FUZZ_MULTIPLIER` when you run a suite, for example `FUZZ_MULTIPLIER=50 npm run test:support` in `frontend/`. A failure prints the seed and path, so you can replay it.

Renovate (`renovate.json`) targets `dev` on Mondays before 6 a.m. Eastern.
Routine version updates wait at least 14 days. The CI image and
the Biome pins update in the same PR as their packages. Playwright, `posthog-js` and major
versions wait for approval on the [Dependency Dashboard](https://github.com/CodesWhat/codeswhat.com/issues/275).

## Deployment and verification

Vercel's Git integration deploys `main` to production with `frontend/` as the
project root. Production is the only deployment target: `dev` doesn't deploy
and there are no preview deployments. Verify the deployment's source commit and the actual page after
promotion. A successful build or pageview event does not prove that the page's
client components initialized.

Marketing pages are prerendered. `next.config.ts` defines the security headers, and
the CSP is one static policy whose `script-src` hashes each inline script. Next writes
per-build inline scripts into every page, so `csp-adapter.mjs` computes the hashes in
`next build` and fills them in before delegating to Vercel's build adapter. Check the theme toggle and specimen plates when changing scripts,
headers or rendering.

A project page is put together from a few files in `frontend/lib/`:

- `project-slugs.ts` lists every project, in the same order as `site-config.ts`.
- `site-config.ts` has the name, description, license and language. Set `retired: true` when a
  project won't get more updates. Its page stays up and says so.
- `specimens.ts` has the homepage summaries, field notes, repo and docs links, and the "Runs on" line. The
  Releases button and the Help link come from the repo link. Without one, Help is our email
  address. When a project changes what it needs to run, update its line here too.
- `screenshots.ts` has the screenshot's height and alt text. The images go in
  `frontend/public/shots/` as `<slug>-800.webp` and `<slug>-1600.webp`. Only use ones the
  project already publishes, with demo data in them. The page adds a version from each
  WebP's contents, so replacing a file under the same name is enough. For a single original, set
  `original.src` and `original.width` and let Next serve responsive sizes. Dilated uses
  [the Awake capture](https://github.com/CodesWhat/dilated/blob/6c2b594/docs/screenshots/awake.png)
  unchanged. Refresh its filename with the first eight characters of the Git blob ID
  and update the dimensions and alt text when the capture changes. The older Dilated
  images stay for open tabs. Mouthtype's comes from `mouthtype-home-light.png`, cropped to the
  window so its shadow margin doesn't show inside our frame. Phones also get a link to the full-size file, except for
  `wideOnly` captures, which they don't show.

The homepage uses the Drydock and Mouthtype screenshots to show how Scott built two of his own tools.

The header, catalogue, project pages and share cards use the transparent WebPs
in `frontend/public/sprites/`. Keep the 1254 × 1254 originals at full resolution.
We used cwebp at quality 94 with sharp YUV conversion and lossless alpha.
The browser picks a smaller copy, or the original, to fit each placement. When
the art changes, run `npm run sprites` in `frontend/` and commit the copies it
writes beside the originals. Changing an image's bytes updates its URL on the
next build.

Keep the PNGs alongside the WebPs for pages opened before the format change.
When changing formats again, ship both sets of files before switching URLs so
the previous release can still serve images after a rollback.

Run `npm run og` from `frontend/` after changing the roster order or anything
shown on a share card, including artwork, names, Latin names, categories,
taglines and status. Commit the updated artwork and the regenerated cards in
`public/og.png` and `public/og/`.

Analytics uses the shared CodesWhat Public Websites PostHog project through
`e.codeswhat.com`, with the existing cookieless sanitizer. Local
development and CI leave its production-only environment values unset.
Newsletter delivery uses server-side EmailOctopus credentials. See the
[deployment guide](frontend/README-VERCEL.md) for configuration.

## Repository boundaries

Internal plans and operational scratch belong in ignored `.planning/`, and
`.claude/` stays ignored to protect nested agent worktrees. Neither is a build input.
Don't commit credentials or local environment files. Existing public source
does not imply that private planning is safe to publish here.

## License

All rights reserved. See [LICENSE](LICENSE). The projects the site describes have their own licenses.

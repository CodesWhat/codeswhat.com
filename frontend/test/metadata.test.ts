import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLlmsTxt } from "../lib/llms.ts";
import {
  DESCRIPTION_MAX,
  DESCRIPTION_MIN,
  projectDescription,
  projectTitle,
  TITLE_MAX,
} from "../lib/project-meta.ts";
import { homepageJsonLd, projectPageJsonLd } from "../lib/project-schema.ts";
import { buildSecurityTxt } from "../lib/security-txt.ts";
import { BASE_URL, SITE_CONFIG } from "../lib/site-config.ts";
import { SPECIMENS } from "../lib/specimens.ts";

const specimen = (slug: string) => {
  const found = SPECIMENS.find((s) => s.slug === slug);
  assert.ok(found, slug);
  return found;
};

test("the homepage tells search engines who runs the site and how to reach them", () => {
  assert.equal(homepageJsonLd["@context"], "https://schema.org");
  assert.deepEqual(homepageJsonLd["@graph"].slice(0, 3), [
    {
      "@type": "Organization",
      "@id": `${BASE_URL}/#org`,
      name: "CodesWhat",
      url: BASE_URL,
      logo: `${BASE_URL}/icon-512x512.png`,
      description: SITE_CONFIG.description,
      founder: { "@id": `${BASE_URL}/#scott` },
      sameAs: ["https://github.com/CodesWhat"],
      contactPoint: {
        "@type": "ContactPoint",
        email: "hello@codeswhat.com",
        contactType: "customer support",
      },
    },
    {
      "@type": "WebSite",
      "@id": `${BASE_URL}/#website`,
      url: BASE_URL,
      name: "CodesWhat",
      publisher: { "@id": `${BASE_URL}/#org` },
    },
    {
      "@type": "Person",
      "@id": `${BASE_URL}/#scott`,
      name: "Scott Benson",
      url: "https://scottbenson.dev",
    },
  ]);
});

test("a project page's breadcrumb goes from the homepage to the project", () => {
  const breadcrumb = projectPageJsonLd(specimen("drydock"))["@graph"][1];
  assert.deepEqual(breadcrumb, {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "CodesWhat", item: BASE_URL },
      {
        "@type": "ListItem",
        position: 2,
        name: "Drydock",
        item: `${BASE_URL}/projects/drydock`,
      },
    ],
  });
});

test("llms.txt gives each project its links, and leaves out ones it doesn't have", () => {
  const text = buildLlmsTxt();
  // One project's lines, wherever it sits in the list.
  const entry = (name: string) => {
    const start = text.indexOf(`- [${name}](`);
    assert.notEqual(start, -1, name);
    return text.slice(start).split(/\n(?=- \[|\n)/)[0];
  };
  const drydock = specimen("drydock");
  assert.equal(
    entry("Drydock"),
    [
      `- [Drydock](https://getdrydock.com): ${drydock.about} ${drydock.license}, ${drydock.language}.`,
      `  - Field notes: ${BASE_URL}/projects/drydock`,
      "  - Repository: https://github.com/CodesWhat/drydock",
      "  - Docs: https://getdrydock.com/docs",
    ].join("\n"),
  );
  assert.doesNotMatch(entry("Drydock"), /No longer updated/);
  assert.match(entry("CareerRat"), / No longer updated\. MIT, JavaScript\.\n/);
  const conga = entry("Conga Crawler");
  assert.deepEqual(conga.split("\n").slice(1), [
    `  - Field notes: ${BASE_URL}/projects/conga-crawler`,
  ]);
  // No site of its own, so the name links to its field notes and there's no Docs line.
  const claudeline = specimen("claudeline");
  assert.equal(
    entry("claudeline"),
    [
      `- [claudeline](${BASE_URL}/projects/claudeline): ${claudeline.about} MIT, Bash.`,
      `  - Field notes: ${BASE_URL}/projects/claudeline`,
      "  - Repository: https://github.com/CodesWhat/claudeline",
    ].join("\n"),
  );

  assert.ok(
    text.startsWith(`# CodesWhat\n\n> ${SITE_CONFIG.description}\n\nCodesWhat is Scott Benson`),
  );
  assert.match(text, /## Optional\n\n- \[Support CodesWhat\]\(\S+\/support\)/);
});

test("security.txt says which language to report in", () => {
  assert.match(buildSecurityTxt(), /^Preferred-Languages: en$/m);
});

const project = {
  name: "Name",
  tagline: "Tagline",
  about: "",
  kind: "Server tool",
  license: "MIT",
  language: "Go",
};

test("a title keeps the site name only while it fits", () => {
  const fits = "x".repeat(TITLE_MAX - "Name:  | CodesWhat".length);
  assert.equal(
    projectTitle({ ...project, tagline: fits }, "CodesWhat"),
    `Name: ${fits} | CodesWhat`,
  );
  assert.equal(projectTitle({ ...project, tagline: `${fits}x` }, "CodesWhat"), `Name: ${fits}x`);
});

test("a description uses the fullest wording that fits", () => {
  // `about` is padded so the wording in question lands exactly on its limit.
  const at = (length: number, ending: string, extra = {}) => {
    const about = "x".repeat(length - ending.length);
    return projectDescription({ ...project, ...extra, about }).slice(about.length);
  };
  const plain = " It's open source under MIT and written in Go.";
  const long = " It's an open-source server tool under MIT, written in Go.";
  const medium = " Written in Go, licensed under MIT.";

  assert.equal(at(DESCRIPTION_MIN - 1, plain), long);
  assert.equal(at(DESCRIPTION_MIN, plain), plain);
  assert.equal(at(DESCRIPTION_MAX, plain), plain);
  assert.equal(at(DESCRIPTION_MAX + 1, plain), medium);
  assert.equal(at(DESCRIPTION_MAX, medium), medium);
  assert.equal(at(DESCRIPTION_MAX + 1, medium), " Licensed under MIT.");

  assert.match(
    at(DESCRIPTION_MIN - 1, plain, { kind: "macOS app" }),
    /open-source macOS app under/,
  );
  assert.match(
    at(DESCRIPTION_MIN - 1, plain, { kind: "MCP server" }),
    /open-source MCP server under/,
  );
});

test("a project that isn't open source never claims to be", () => {
  assert.equal(
    projectDescription({ ...project, about: "A game.", license: "All rights reserved" }),
    "A game. All rights reserved.",
  );
});

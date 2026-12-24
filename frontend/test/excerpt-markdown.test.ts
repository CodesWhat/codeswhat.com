import assert from "node:assert/strict";
import { test } from "node:test";
import { excerptParagraph, excerptSteps, parseExcerptInline } from "../lib/excerpt-markdown.ts";

const text = (value: string) => ({ type: "text", text: value });
const bold = (value: string) => ({ type: "bold", text: value });
const link = (value: string, href: string) => ({ type: "link", text: value, href });

test("bold becomes its own part", () => {
  assert.deepEqual(parseExcerptInline("hold **Fn**, speak"), [
    text("hold "),
    bold("Fn"),
    text(", speak"),
  ]);
  assert.deepEqual(parseExcerptInline("**General**"), [bold("General")]);
});

test("an https link becomes its own part", () => {
  assert.deepEqual(parseExcerptInline("from [dilated.app](https://dilated.app/download/file)."), [
    text("from "),
    link("dilated.app", "https://dilated.app/download/file"),
    text("."),
  ]);
});

test("bold and a link on one line both count", () => {
  assert.deepEqual(parseExcerptInline("**Open** [the app](https://example.com) now"), [
    bold("Open"),
    text(" "),
    link("the app", "https://example.com"),
    text(" now"),
  ]);
});

test("unmatched asterisks and brackets stay as written", () => {
  for (const source of [
    "a ** b",
    "**never closed",
    "[no address]",
    "[half](https://example.com",
    "see (https://example.com)",
    "****",
  ]) {
    assert.deepEqual(parseExcerptInline(source), [text(source)], source);
  }
  assert.deepEqual(parseExcerptInline("[a [b](https://example.com)"), [
    text("[a "),
    link("b", "https://example.com"),
  ]);
});

test("a link that isn't https stays text", () => {
  for (const source of [
    "[x](http://example.com)",
    "[x](javascript:alert)",
    "[x](/relative)",
    "[x](mailto:hello@codeswhat.com)",
  ]) {
    assert.deepEqual(parseExcerptInline(source), [text(source)], source);
  }
});

test("an empty string has no parts", () => {
  assert.deepEqual(parseExcerptInline(""), []);
});

test("steps drop the README's numbers, one step a line", () => {
  assert.deepEqual(excerptSteps("1. Open it.\n2. Click **Go**."), [
    [text("Open it.")],
    [text("Click "), bold("Go"), text(".")],
  ]);
});

test("a paragraph joins the README's hard newlines with spaces", () => {
  assert.deepEqual(excerptParagraph("In **General**,\nclick again."), [
    text("In "),
    bold("General"),
    text(", click again."),
  ]);
});

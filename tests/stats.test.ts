import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SETTINGS,
  countMarkdown,
  markdownToPlainText,
  mergeTextStats,
  segmentCjk,
  tokenize
} from "../src/stats";

const baseSettings = { ...DEFAULT_SETTINGS };

test("counts English words and contractions", () => {
  const stats = countMarkdown("Hello, I can't believe this works.", baseSettings);

  assert.equal(stats.englishWords, 6);
  assert.equal(stats.totalWords, 6);
  assert.equal(stats.frequencies.find((item) => item.term === "can't")?.count, 1);
});

test("removes markdown that should not count by default", () => {
  const markdown = [
    "---",
    "title: Hidden Title",
    "---",
    "Visible words here.",
    "```ts",
    "const hidden = true;",
    "```",
    "`inline hidden`",
    "#private-tag",
    "[visible link](https://example.com)",
    "![[image.png]]"
  ].join("\n");

  const plainText = markdownToPlainText(markdown, baseSettings);
  assert.match(plainText, /Visible words here/);
  assert.doesNotMatch(plainText, /Hidden Title/);
  assert.doesNotMatch(plainText, /const hidden/);
  assert.doesNotMatch(plainText, /private-tag/);
  assert.doesNotMatch(plainText, /image/);
});

test("can include optional markdown regions", () => {
  const settings = {
    ...baseSettings,
    includeFrontmatter: true,
    includeCode: true,
    includeTags: true,
    includeNumbers: true
  };
  const stats = countMarkdown("---\ntitle: Test\n---\n`code` #tag 2026", settings);

  assert.ok(stats.englishWords >= 3);
  assert.equal(stats.numberTokens, 1);
});

test("counts mixed English and CJK text", () => {
  const stats = countMarkdown("I write 中文内容 and 日本語.", baseSettings);

  assert.equal(stats.englishWords, 3);
  assert.ok(stats.cjkWords >= 2);
  assert.equal(stats.totalWords, stats.englishWords + stats.cjkWords);
});

test("segments CJK with locale fallback", () => {
  assert.ok(segmentCjk("中文内容", "zh").length >= 1);
  assert.ok(segmentCjk("日本語です", "ja").length >= 1);
  assert.ok(segmentCjk("한국어문장", "ko").length >= 1);
});

test("tokenizes numbers only when enabled", () => {
  assert.equal(tokenize("Draft 2026 version", baseSettings).some((item) => item.kind === "number"), false);
  assert.equal(tokenize("Draft 2026 version", { ...baseSettings, includeNumbers: true }).some((item) => item.kind === "number"), true);
});

test("merges stats and frequencies", () => {
  const first = countMarkdown("alpha beta beta", baseSettings);
  const second = countMarkdown("beta gamma 中文", baseSettings);
  const merged = mergeTextStats([first, second]);

  assert.equal(merged.englishWords, 5);
  assert.equal(merged.frequencies.find((item) => item.term === "beta")?.count, 3);
});

// Tests for sync-articles.mjs. Run with `npm test`. They use a small made-up article list,
// so they never touch the real content.js or the internet.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildUpdate,
  dataProblems,
  draftProblems,
  findMissing,
  insertArticles,
  insertFullText,
  loadContent,
  toTemplateLiteral,
} from './sync-articles.mjs';

const SITE = 'https://thetacticalgeneralist.substack.com/p/';

// "old-two" has an excerpt that runs over several lines, like some of the real older articles.
// The recent window is 2 articles here instead of 10.
const SAMPLE = `export const latestContent = [
  // ─── PERSONAL FINANCE ─────
  {
    title: "Old Two",
    pillar: "finance",
    format: "written",
    url: "${SITE}old-two-on-substack",
    description: "d",
    date: "2026-01-02",
    slug: "old-two",
    excerpt: \`First with a \\\` backtick.

Second paragraph.\`,
    keywords: ["k"],
    metaDescription: "m",
  },
  // ─── FIELD NOTES ─────
  {
    title: "Old One",
    pillar: "fieldnotes",
    format: "written",
    url: "${SITE}old-one",
    description: "d",
    date: "2026-01-01",
    slug: "old-one",
    excerpt: \`Only line.\`,
    keywords: ["k"],
    metaDescription: "m",
  },
];

export function getRecentSlugs(articles, n = 2) {
  return new Set([...articles].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, n).map((a) => a.slug));
}
`;

const article = (slug, date, pillar = 'fieldnotes') => ({
  title: `Title "${slug}"`,
  pillar,
  url: SITE + slug,
  description: 'What’s this?',
  date,
  slug,
  excerpt: 'Costs $5 and ${not code} with `ticks` and a \\ slash.\n\nTwo “quoted” words.',
  keywords: ['a', 'b', 'c', 'd', 'e', 'f'],
  metaDescription: 'Short.',
});

test('awkward characters survive being saved and loaded', async () => {
  const text = 'A `tick`, ${code}, a \\ slash, \\n typed out, $5, “curly” ’ and\n\na new paragraph.';
  const loaded = await loadContent(`export const t = ${toTemplateLiteral(text)};`);
  assert.equal(loaded.t, text);
});

test('new articles go in their own section, newest first', async () => {
  const out = insertArticles(SAMPLE, [article('newest', '2026-03-02'), article('newer', '2026-03-01'), article('money', '2026-02-01', 'finance')]);
  const { latestContent } = await loadContent(out);
  assert.deepEqual(latestContent.map((a) => a.slug), ['money', 'old-two', 'newest', 'newer', 'old-one']);
});

test('full text lands after a multi-line excerpt (the Nov 19 bug)', async () => {
  const { latestContent } = await loadContent(insertFullText(SAMPLE, 'old-two', 'Full.\n\nText.'));
  const a = latestContent.find((x) => x.slug === 'old-two');
  assert.equal(a.excerpt, 'First with a ` backtick.\n\nSecond paragraph.');
  assert.equal(a.content, 'Full.\n\nText.');
});

for (const [name, source] of [['LF', SAMPLE], ['Windows CRLF', SAMPLE.replace(/\n/g, '\r\n')]]) {
  test(`a whole update adds, backfills and leaves the rest alone (${name} line endings)`, async () => {
    const result = await buildUpdate(source, [article('newest', '2026-03-01')], async (a) => `Body of ${a.slug}`);
    assert.deepEqual(result.backfilled, ['old-one']);
    assert.equal(result.total, 3);
    const { latestContent } = await loadContent(result.source);
    assert.equal(latestContent.find((a) => a.slug === 'old-one').content, 'Body of old-one');
    assert.equal(latestContent.find((a) => a.slug === 'newest').content, undefined);
    assert.equal(/(^|[^\r])\n/.test(result.source), name === 'LF', 'line endings stay consistent');
  });
}

test('an article published out of order gets its full text straight away', async () => {
  const result = await buildUpdate(SAMPLE, [article('late', '2025-12-01')], async (a) => `Body of ${a.slug}`);
  assert.deepEqual(result.backfilled, ['late']);
});

test('nothing new means nothing changes', async () => {
  assert.equal((await buildUpdate(SAMPLE, [], async () => 'x')).source, SAMPLE);
});

test('adding an article twice is refused', async () => {
  await assert.rejects(buildUpdate(SAMPLE, [article('old-one', '2026-03-01')], async () => 'x'), /Already on the site: old-one/);
});

test('a failed download stops the update', async () => {
  const fail = async () => { throw new Error('no internet'); };
  await assert.rejects(buildUpdate(SAMPLE, [article('newest', '2026-03-01')], fail), /no internet/);
});

test('missing articles are matched by Substack link, ignoring skipped and video posts', async () => {
  const { latestContent } = await loadContent(SAMPLE);
  const posts = [
    { slug: 'brand-new', type: 'newsletter' },
    { slug: 'old-two-on-substack', type: 'newsletter' }, // on the site under a different slug
    { slug: 'buttermilk-pie', type: 'newsletter' },
    { slug: 'some-video', type: 'podcast' },
  ];
  assert.deepEqual(findMissing(posts, latestContent).map((p) => p.slug), ['brand-new']);
});

test('an incomplete form is rejected with reasons', () => {
  assert.deepEqual(draftProblems(article('ok', '2026-01-01')), []);
  const blank = { slug: 'x', title: 'T', pillar: '', description: '', keywords: [], metaDescription: '' };
  assert.equal(draftProblems(blank).length, 4);
  assert.match(draftProblems({ ...article('x', '2026-01-01'), metaDescription: 'a'.repeat(160) })[0], /under 160/);
});

test('full text showing in the recent window is caught', async () => {
  const site = await loadContent(insertFullText(SAMPLE, 'old-two', 'Too early.'));
  assert.match(dataProblems(site).join(), /old-two: in the recent 10/);
});

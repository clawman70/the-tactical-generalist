// Adds new Substack articles to src/data/content.js and fills in the full text of
// articles that have aged out of the "recent 10". Used by the tactical-generalist-sync
// skill, so the same tested code runs every time instead of being rewritten per sync.
//
//   node scripts/sync-articles.mjs plan  <workdir>   Find what's missing. Saves each new
//                                                    article's text to <workdir>/<slug>.txt
//                                                    and a form to fill in: <workdir>/drafts.json
//   node scripts/sync-articles.mjs apply <workdir>   Read the filled-in form and update content.js
//   node scripts/sync-articles.mjs check             After `npm run build`: confirm the data, the
//                                                    sitemap and the built pages all agree
//
// Only five things need judgment, and they are the blanks in drafts.json: pillar, description,
// keywords, metaDescription, and (rarely) a corrected title. Everything else is copied from
// Substack word for word.
//
// Safety: `apply` builds the whole new file in memory, loads it, and compares every existing
// article with the original. If anything is off it stops and content.js is left untouched.
//
// Nothing is reused between syncs: `plan` always downloads fresh, and `apply` refuses a plan
// more than 24 hours old, in case an article was edited on Substack in the meantime.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { fetchArticleContent } from './fetch-article-content.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_FILE = path.join(ROOT, 'src', 'data', 'content.js');
const SUBSTACK = 'https://thetacticalgeneralist.substack.com';
const PLAN_MAX_AGE_HOURS = 24;
const EXCERPT_PARAGRAPHS = 3;
const MIN_BODY_CHARS = 500; // anything shorter means Substack's page didn't load properly

// Posts that never go on the site. Video posts are also skipped automatically.
export const SKIP_SLUGS = [
  'start-here',
  'buttermilk-pie',
  'best-chocolate-chip-cookies',
  'vanilla-creme-brulee',
  'the-ball',
];

// Pillar key -> the section heading it sits under in content.js
export const SECTIONS = {
  finance: 'PERSONAL FINANCE',
  career: 'BUSINESS & CAREER',
  lifeskills: 'LIFE SKILLS',
  mindset: 'PHILOSOPHY & MINDSET',
  fieldnotes: 'FIELD NOTES',
};

// ---------- Substack ----------

// Substack sometimes answers "too many requests" (429). Wait and try again when it does.
async function withRetry(fn, waitMs = 10000) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === 5 || !/\b429\b/.test(err.message)) throw err;
      await new Promise((resolve) => setTimeout(resolve, waitMs * attempt));
    }
  }
}

async function fetchAllPosts() {
  const posts = [];
  let cursor = null;
  do {
    const url = `${SUBSTACK}/api/v1/archive?sort=new${cursor ? `&cursor=${cursor}` : ''}`;
    const page = await withRetry(async () => {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error(`Fetch failed for ${url}: ${res.status}`);
      return res.json();
    });
    if (!Array.isArray(page.posts)) throw new Error('Substack archive format has changed: no "posts" list');
    posts.push(...page.posts);
    cursor = page.posts.length ? page.nextCursor : null;
  } while (cursor);
  if (posts.length === 0) throw new Error('Substack returned no posts at all');
  return posts;
}

async function fetchBody(url) {
  const body = (await withRetry(() => fetchArticleContent(url))).replace(/\r\n/g, '\n');
  if (body.length < MIN_BODY_CHARS) {
    throw new Error(`Only got ${body.length} characters of text for ${url}. Check the post on Substack.`);
  }
  return body;
}

// ---------- reading and editing content.js ----------

// Load a version of content.js from its text, without needing it saved to disk first.
export function loadContent(source) {
  return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);
}

const urlSlug = (url) => url.replace(/\/+$/, '').split('/p/')[1];

// Compare by Substack link, not by `slug`: about a dozen older articles use a different
// slug on the site than on Substack.
export function findMissing(posts, articles) {
  const onSite = new Set(articles.map((a) => urlSlug(a.url)));
  return posts.filter(
    (p) => p.type === 'newsletter' && !SKIP_SLUGS.includes(p.slug) && !onSite.has(p.slug)
  );
}

export function needsFullText({ latestContent, getRecentSlugs }) {
  const recent = getRecentSlugs(latestContent);
  return latestContent.filter((a) => !recent.has(a.slug) && !a.content);
}

// Make text safe inside a `backtick string`, on one line, the way content.js stores it.
export function toTemplateLiteral(text) {
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${')
    .replace(/\r?\n/g, '\\n');
  return `\`${escaped}\``;
}

function entryLines(a) {
  return [
    '  {',
    `    title: ${JSON.stringify(a.title)},`,
    `    pillar: ${JSON.stringify(a.pillar)},`,
    '    format: "written",',
    `    url: ${JSON.stringify(a.url)},`,
    `    description: ${JSON.stringify(a.description)},`,
    `    date: ${JSON.stringify(a.date)},`,
    `    slug: ${JSON.stringify(a.slug)},`,
    `    excerpt: ${toTemplateLiteral(a.excerpt)},`,
    `    keywords: [${a.keywords.map((k) => JSON.stringify(k)).join(', ')}],`,
    `    metaDescription: ${JSON.stringify(a.metaDescription)},`,
    '  },',
  ];
}

// Put new articles at the top of their pillar's section, newest first.
export function insertArticles(source, articles) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const oldestFirst = [...articles].sort((a, b) => a.date.localeCompare(b.date));
  for (const a of oldestFirst) {
    const heading = `  // ─── ${SECTIONS[a.pillar]} ─`;
    const at = source.indexOf(heading);
    if (at < 0) throw new Error(`Section heading not found in content.js: ${SECTIONS[a.pillar]}`);
    const lineEnd = source.indexOf(eol, at) + eol.length;
    source = source.slice(0, lineEnd) + entryLines(a).join(eol) + eol + source.slice(lineEnd);
  }
  return source;
}

// Add the `content` line straight after an article's excerpt. Some older excerpts run over
// several lines, so this walks to the excerpt's closing backtick instead of assuming the
// excerpt is one line. (Assuming one line is what misplaced the text on Nov 19, 2026.)
export function insertFullText(source, slug, body) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const slugAt = source.indexOf(`${eol}    slug: ${JSON.stringify(slug)},${eol}`);
  if (slugAt < 0) throw new Error(`Could not find ${slug} in content.js`);
  const marker = `${eol}    excerpt: \``;
  const excerptAt = source.indexOf(marker, slugAt);
  const entryEnd = source.indexOf(`${eol}  },`, slugAt);
  if (excerptAt < 0 || excerptAt > entryEnd) throw new Error(`Could not find the excerpt for ${slug}`);

  let i = excerptAt + marker.length;
  while (i < source.length && source[i] !== '`') i += source[i] === '\\' ? 2 : 1;
  const after = i + 1;
  if (source.slice(after, after + 1 + eol.length) !== `,${eol}`) {
    throw new Error(`Unexpected layout after the excerpt for ${slug}`);
  }
  const insertAt = after + 1 + eol.length;
  return `${source.slice(0, insertAt)}    content: ${toTemplateLiteral(body)},${eol}${source.slice(insertAt)}`;
}

// ---------- checks ----------

// Problems with the filled-in form, in plain words. An empty list means it's good.
export function draftProblems(d) {
  const problems = [];
  const say = (msg) => problems.push(`${d.slug}: ${msg}`);
  if (!Object.hasOwn(SECTIONS, d.pillar)) say(`pillar must be one of ${Object.keys(SECTIONS).join(', ')}`);
  for (const field of ['title', 'description', 'metaDescription']) {
    if (typeof d[field] !== 'string' || !d[field].trim()) say(`${field} is blank`);
  }
  if ((d.metaDescription || '').length >= 160) {
    say(`metaDescription is ${d.metaDescription.length} characters; it must be under 160`);
  }
  const keywords = Array.isArray(d.keywords) ? d.keywords : [];
  if (keywords.length !== 6 || new Set(keywords).size !== 6 || keywords.some((k) => !String(k).trim())) {
    say('keywords must be 6 different phrases');
  }
  return problems;
}

// Problems with the article list itself.
export function dataProblems({ latestContent, getRecentSlugs }) {
  const problems = [];
  const recent = getRecentSlugs(latestContent);
  const seen = new Set();
  for (const a of latestContent) {
    for (const key of [a.slug, a.url]) {
      if (seen.has(key)) problems.push(`duplicate: ${key}`);
      seen.add(key);
    }
    if (recent.has(a.slug) && a.content) problems.push(`${a.slug}: in the recent 10 but shows its full text`);
    if (!recent.has(a.slug) && !a.content) problems.push(`${a.slug}: older than the recent 10 but has no full text`);
  }
  return problems;
}

// Build the new content.js in memory and prove it changed only what it should.
// `getBody(article)` returns the full text of an article that needs it.
export async function buildUpdate(source, newArticles, getBody) {
  const before = await loadContent(source);
  const onSite = new Set(before.latestContent.flatMap((a) => [a.slug, a.url]));
  const repeats = newArticles.filter((a) => onSite.has(a.slug) || onSite.has(a.url));
  if (repeats.length) {
    throw new Error(`content.js was NOT changed. Already on the site: ${repeats.map((a) => a.slug).join(', ')}. Run plan again.`);
  }
  let updated = insertArticles(source, newArticles);

  const bodies = new Map();
  for (const a of needsFullText(await loadContent(updated))) {
    const body = await getBody(a);
    bodies.set(a.slug, body);
    updated = insertFullText(updated, a.slug, body);
  }

  const after = await loadContent(updated);
  const problems = dataProblems(after);
  const newSlugs = new Set(newArticles.map((a) => a.slug));
  const withBody = (a) => (bodies.has(a.slug) ? { ...a, content: bodies.get(a.slug) } : a);

  const existing = after.latestContent.filter((a) => !newSlugs.has(a.slug));
  if (existing.length !== before.latestContent.length) problems.push('the number of existing articles changed');
  before.latestContent.forEach((a, i) => {
    if (!isDeepStrictEqual(existing[i], withBody(a))) problems.push(`${a.slug}: existing article was altered`);
  });
  for (const a of newArticles) {
    const saved = after.latestContent.find((x) => x.slug === a.slug);
    if (!isDeepStrictEqual(saved, withBody({ ...a, format: 'written' }))) {
      problems.push(`${a.slug}: new article did not save correctly`);
    }
  }
  if (problems.length) throw new Error(`content.js was NOT changed. Problems:\n- ${problems.join('\n- ')}`);
  return { source: updated, backfilled: [...bodies.keys()], total: after.latestContent.length };
}

// ---------- commands ----------

async function plan(workdir) {
  const site = await loadContent(readFileSync(CONTENT_FILE, 'utf8'));
  const missing = findMissing(await fetchAllPosts(), site.latestContent);
  mkdirSync(workdir, { recursive: true });

  const articles = [];
  for (const post of missing) {
    const url = `${SUBSTACK}/p/${post.slug}`;
    writeFileSync(path.join(workdir, `${post.slug}.txt`), await fetchBody(url));
    articles.push({
      slug: post.slug,
      url,
      title: post.title.trim(),
      subtitle: (post.subtitle || '').trim(), // for reference only; not saved to the site
      date: post.post_date.slice(0, 10),
      pillar: '',
      description: '',
      keywords: [],
      metaDescription: '',
    });
  }
  const draftsPath = path.join(workdir, 'drafts.json');
  writeFileSync(draftsPath, JSON.stringify({ plannedAt: new Date().toISOString(), articles }, null, 2));

  const waiting = needsFullText(site);
  console.log(`On the site now: ${site.latestContent.length} articles. New on Substack: ${articles.length}.`);
  for (const a of articles) console.log(`  ${a.date}  ${a.title}  (${a.slug}.txt)`);
  if (waiting.length) console.log(`Already overdue for full text: ${waiting.map((a) => a.slug).join(', ')}`);
  if (articles.length) console.log(`Fill in the blanks in ${draftsPath}, then run apply.`);
  else if (waiting.length) console.log('No blanks to fill in. Run apply to add the overdue text.');
  else console.log('The site is up to date. Nothing to apply.');
}

async function apply(workdir) {
  const { plannedAt, articles } = JSON.parse(readFileSync(path.join(workdir, 'drafts.json'), 'utf8'));
  const ageHours = (Date.now() - Date.parse(plannedAt)) / 36e5;
  if (!(ageHours < PLAN_MAX_AGE_HOURS)) throw new Error('This plan is over 24 hours old. Run plan again.');

  const problems = articles.flatMap(draftProblems);
  if (problems.length) throw new Error(`content.js was NOT changed. Fix drafts.json:\n- ${problems.join('\n- ')}`);

  const planned = new Map(
    articles.map((a) => [a.slug, readFileSync(path.join(workdir, `${a.slug}.txt`), 'utf8')])
  );
  const newArticles = articles.map((a) => ({
    title: a.title,
    pillar: a.pillar,
    url: a.url,
    description: a.description,
    date: a.date,
    slug: a.slug,
    excerpt: planned.get(a.slug).split('\n\n').slice(0, EXCERPT_PARAGRAPHS).join('\n\n'),
    keywords: a.keywords,
    metaDescription: a.metaDescription,
  }));

  const original = readFileSync(CONTENT_FILE, 'utf8');
  const result = await buildUpdate(original, newArticles, (a) => planned.get(a.slug) ?? fetchBody(a.url));
  if (result.source === original) {
    console.log('Nothing to change.');
    return;
  }
  // Save beside the real file, then swap it in, so a crash can't leave a half-written file.
  const temp = `${CONTENT_FILE}.tmp`;
  writeFileSync(temp, result.source);
  renameSync(temp, CONTENT_FILE);
  console.log(`Added ${newArticles.length}: ${newArticles.map((a) => a.title).join(' | ') || '(none)'}`);
  console.log(`Full text added to ${result.backfilled.length}: ${result.backfilled.join(', ') || '(none)'}`);
  console.log(`The site now has ${result.total} articles. Every existing article was checked and is unchanged.`);
}

async function check() {
  const site = await loadContent(readFileSync(CONTENT_FILE, 'utf8'));
  const problems = dataProblems(site);
  const home = path.join(ROOT, 'dist', 'index.html');
  if (!existsSync(home) || statSync(home).mtimeMs < statSync(CONTENT_FILE).mtimeMs) {
    problems.push('the build is missing or older than content.js: run npm run build first');
  } else {
    const sitemap = readFileSync(path.join(ROOT, 'public', 'sitemap.xml'), 'utf8');
    for (const { slug } of site.latestContent) {
      if (!sitemap.includes(`/articles/${slug}</loc>`)) problems.push(`${slug}: missing from sitemap.xml`);
      if (!existsSync(path.join(ROOT, 'dist', 'articles', `${slug}.html`))) problems.push(`${slug}: no built page`);
    }
  }
  if (problems.length) throw new Error(`Problems found:\n- ${problems.join('\n- ')}`);
  console.log(`All ${site.latestContent.length} articles have valid data, a sitemap entry and a built page.`);
}

// Run only when called from the command line, not when the tests import this file.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, workdir] = process.argv.slice(2);
  try {
    if (command === 'plan' && workdir) await plan(workdir);
    else if (command === 'apply' && workdir) await apply(workdir);
    else if (command === 'check') await check();
    else throw new Error('Usage: node scripts/sync-articles.mjs plan <workdir> | apply <workdir> | check');
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

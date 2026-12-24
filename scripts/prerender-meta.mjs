// Post-build step: generates a static HTML file per route (article, pillar,
// catalog) with the correct <title>/meta tags baked into the raw HTML.
//
// Why: react-helmet-async already sets correct per-page tags, but only
// client-side after JS runs. Bots that don't execute JS (most social-media
// link-preview crawlers) and the very first HTTP response Google fetches
// only ever see the generic homepage tags in dist/index.html. This script
// mirrors exactly what each page's <Helmet> block sets, so the same tags
// are visible in the raw HTML too — the visible page body is still the
// normal client-rendered SPA once JS loads.
//
// Runs as the npm `postbuild` hook, after `vite build` has already produced
// dist/index.html with real (hashed) asset paths — this script only edits
// the <head> of a copy of that file, never reconstructs it from scratch.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
// Routes are written as flat dist/articles/{slug}.html files (not
// {slug}/index.html) paired with vercel.json's `cleanUrls: true` — this is
// Vercel's documented mechanism for serving an extensionless clean URL from
// a static .html file, and takes precedence over the SPA catch-all rewrite
// the same way favicon.png already does. A directory-index approach
// (dist/articles/{slug}/index.html) was tried first but only resolved with
// a trailing slash locally, which doesn't match any real link/canonical URL
// in the app — cleanUrls avoids that trailing-slash sensitivity entirely.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { latestContent, pillarStyles, pillarDescriptions } from '../src/data/content.js';
import { guides } from '../src/data/financialLiteracy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, '..', 'dist');
const SITE = 'https://tacticalgeneralist.com';

const baseHtml = readFileSync(path.join(distDir, 'index.html'), 'utf-8');

function setTitle(html, title) {
  // Use a function replacer — a string replacer would treat "$" sequences
  // in the title (e.g. dollar amounts like "$2,500") as regex backreferences.
  return html.replace(/<title>.*?<\/title>/, () => `<title>${escapeHtml(title)}</title>`);
}

function setMetaContent(html, matchAttr, content) {
  const re = new RegExp(`(<meta[^>]*${matchAttr}[^>]*content=")[^"]*(")`, 'i');
  // Without this, a tag renamed or removed in index.html would be skipped without any warning.
  if (!re.test(html)) throw new Error(`index.html has no <meta ${matchAttr}> tag to fill in`);
  return html.replace(re, (_match, open, close) => `${open}${escapeHtml(content)}${close}`);
}

// The description Google shows, plus the title and description in link previews.
// Facebook, LinkedIn and messaging apps read the og: tags; X reads the twitter: ones.
function setDescriptions(html, title, description) {
  html = setMetaContent(html, 'name="description"', description);
  html = setMetaContent(html, 'property="og:title"', title);
  html = setMetaContent(html, 'property="og:description"', description);
  html = setMetaContent(html, 'name="twitter:title"', title);
  return setMetaContent(html, 'name="twitter:description"', description);
}

// Point the page's "official address" tags at the page itself. index.html carries the
// homepage's address, and every page starts as a copy of it, so this has to REPLACE the tag.
// Adding a second one leaves the page telling Google that it is really the homepage.
function setPageUrl(html, routePath) {
  const url = `${SITE}/${routePath}`;
  return setMetaContent(html, 'property="og:url"', url).replace(
    /<link rel="canonical"[^>]*>/,
    () => `<link rel="canonical" href="${url}" />`
  );
}

function insertBeforeHeadClose(html, snippet) {
  return html.replace('</head>', `  ${snippet}\n</head>`);
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function writeRoute(routePath, html) {
  // routePath e.g. "articles/some-slug" -> dist/articles/some-slug.html
  html = setPageUrl(html, routePath);

  // Stop the build rather than publish a page with a missing, wrong or duplicate address.
  const addresses = [...html.matchAll(/<link rel="canonical" href="([^"]*)"/g)].map((m) => m[1]);
  if (addresses.length !== 1 || addresses[0] !== `${SITE}/${routePath}`) {
    throw new Error(`${routePath}: expected one canonical tag for this page, found: ${addresses.join(', ') || 'none'}`);
  }

  const outPath = path.join(distDir, `${routePath}.html`);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, html);
}

let count = 0;

// --- Articles: /articles/{slug} ---
for (const article of latestContent) {
  let html = baseHtml;
  html = setTitle(html, `${article.title} | The Tactical Generalist`);
  html = setDescriptions(html, article.title, article.metaDescription);
  html = insertBeforeHeadClose(
    html,
    `<meta name="keywords" content="${escapeHtml(article.keywords.join(', '))}" />\n` +
      `  <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: article.title,
        author: { '@type': 'Person', name: 'Jeff Clawson' },
        datePublished: article.date,
        publisher: { '@type': 'Organization', name: 'The Tactical Generalist', url: SITE },
      })}</script>`
  );
  writeRoute(`articles/${article.slug}`, html);
  count++;
}

// --- Pillars: /articles/{pillar} ---
for (const pillar of Object.keys(pillarStyles)) {
  let html = baseHtml;
  html = setTitle(html, `${pillarStyles[pillar].label} Articles | The Tactical Generalist`);
  html = setDescriptions(html, `${pillarStyles[pillar].label} Articles`, pillarDescriptions[pillar]);
  writeRoute(`articles/${pillar}`, html);
  count++;
}

// --- Catalog: /articles ---
{
  let html = baseHtml;
  html = setTitle(html, 'All Articles | The Tactical Generalist');
  html = setDescriptions(
    html,
    'All Articles',
    'Browse all articles from The Tactical Generalist — life lessons and observations on finance, career, life skills, mindset, and everything in between.'
  );
  writeRoute('articles', html);
  count++;
}

// --- Financial Literacy guides: /financial-literacy/{slug} ---
// Only guides with finished `blocks` content get a prerendered file — a
// "coming soon" placeholder isn't worth baking crawlable meta tags for yet.
const finishedGuides = guides.filter((guide) => guide.blocks);
for (const guide of finishedGuides) {
  let html = baseHtml;
  html = setTitle(html, `${guide.title} | Financial Literacy | The Tactical Generalist`);
  html = setDescriptions(html, guide.title, guide.metaDescription);
  html = insertBeforeHeadClose(
    html,
    `<script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'TechArticle',
        headline: guide.title,
        description: guide.metaDescription,
        publisher: { '@type': 'Organization', name: 'The Tactical Generalist', url: SITE },
      })}</script>`
  );
  writeRoute(`financial-literacy/${guide.slug}`, html);
  count++;
}

// --- Financial Literacy landing: /financial-literacy ---
{
  let html = baseHtml;
  html = setTitle(html, 'Financial Literacy | The Tactical Generalist');
  html = setDescriptions(
    html,
    'Financial Literacy | The Tactical Generalist',
    'How we got here: a set of plain, mechanics-first guides on the decisions that come up when planning for retirement.'
  );
  writeRoute('financial-literacy', html);
  count++;
}

console.log(`Prerendered ${count} static routes (${latestContent.length} articles, 5 pillars, 1 catalog, ${finishedGuides.length} financial literacy guides, 1 financial literacy landing).`);

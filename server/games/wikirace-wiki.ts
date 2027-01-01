import { readLimitedText } from '../security';

export interface WikiArticle {
  title: string;
  html: string;
  links: string[];
}

export type ArticleFetcher = (title: string) => Promise<WikiArticle>;

export const CURATED_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['Banana', 'Moon'],
  ['Pizza', 'World War II'],
  ['Coffee', 'Ancient Rome'],
  ['Lego', 'Black hole'],
  ['Penguin', 'Eiffel Tower'],
  ['Tetris', 'Albert Einstein'],
  ['Chocolate', 'Solar System'],
  ['Pirate', 'Olympics'],
  ['Sushi', 'Shakespeare'],
  ['Dinosaur', 'Internet'],
  ['Bicycle', 'Mount Everest'],
  ['Vampire', 'Mars'],
  ['Guitar', 'Statue of Liberty'],
  ['Volcano', 'Monopoly (game)'],
  ['Chess', 'Antarctica'],
  ['Pineapple', 'Isaac Newton'],
  ['Submarine', 'Cleopatra'],
  ['Pancake', 'DNA'],
  ['Kangaroo', 'Apollo 11'],
  ['Skateboard', 'French Revolution'],
  ['Potato', 'Milky Way'],
  ['Taco', 'Leonardo da Vinci'],
  ['Origami', 'Titanic'],
  ['Cactus', 'Jazz'],
];

const IGNORED_NAMESPACES = new Set([
  'file',
  'image',
  'media',
  'special',
  'talk',
  'user',
  'user_talk',
  'wikipedia',
  'wikipedia_talk',
  'project',
  'project_talk',
  'portal',
  'portal_talk',
  'template',
  'template_talk',
  'help',
  'help_talk',
  'category',
  'category_talk',
  'module',
  'module_talk',
  'mediawiki',
  'mediawiki_talk',
  'draft',
  'draft_talk',
  'timedtext',
  'book',
  'mos',
]);

const CACHE_LIMIT = 400;
const articleCache = new Map<string, WikiArticle>();
const pendingArticles = new Map<string, Promise<WikiArticle>>();

export function normalizeTitle(title: string): string {
  return title.trim().replace(/_/g, ' ').replace(/\s+/g, ' ').toLowerCase();
}

function extractWikiTarget(href: string): string | null {
  if (!href.startsWith('/wiki/')) return null;
  const withoutPrefix = href.slice('/wiki/'.length);
  const cleanSlug = withoutPrefix.split('#')[0]?.split('?')[0] ?? '';
  if (!cleanSlug) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(cleanSlug);
  } catch {
    return null;
  }

  const colonIdx = decoded.indexOf(':');
  if (colonIdx > 0) {
    const ns = decoded.slice(0, colonIdx).replace(/\s+/g, '_').toLowerCase();
    if (IGNORED_NAMESPACES.has(ns)) {
      return null;
    }
  }

  const title = decoded.replace(/_/g, ' ').trim();
  return title || null;
}

const DROPPED_SELECTOR =
  'img, picture, svg, math, figure, figcaption, table, caption, .thumb, .thumbcaption, .gallery, .gallerytext, script, style, noscript, iframe, object, embed, link, meta, form, input, button, video, audio, canvas, template, base';

export function sanitizeWikiHtml(rawHtml: string): { html: string; links: string[] } {
  const linkSet = new Set<string>();

  const stripped = new HTMLRewriter()
    .on(DROPPED_SELECTOR, {
      element(el) {
        el.remove();
      },
    })
    .transform(rawHtml);

  const safeTags = new Set(['a', 'p', 'div', 'span', 'section', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'b', 'strong', 'i', 'em', 'small', 'sup', 'sub', 'br', 'hr', 'blockquote', 'code', 'pre']);
  const html = new HTMLRewriter().on('*', {
    element(el) {
      if (!safeTags.has(el.tagName)) { el.remove(); return; }
      const target = el.tagName === 'a' ? extractWikiTarget(el.getAttribute('href') ?? '') : null;
      for (const [name] of Array.from(el.attributes)) el.removeAttribute(name);
      if (el.tagName !== 'a') return;
      if (target) {
        linkSet.add(target);
        el.setAttribute('href', '#').setAttribute('class', 'wr-link').setAttribute('data-wiki-title', target);
      } else {
        el.setAttribute('class', 'wr-dead-link');
      }
    },
  }).transform(stripped);

  return { html, links: Array.from(linkSet) };
}

function cacheSet(key: string, article: WikiArticle): void {
  if (!articleCache.has(key) && articleCache.size >= CACHE_LIMIT) {
    const oldest = articleCache.keys().next().value;
    if (oldest !== undefined) articleCache.delete(oldest);
  }
  articleCache.set(key, article);
}

function setCachedArticle(requestedTitle: string, article: WikiArticle): void {
  cacheSet(normalizeTitle(requestedTitle), article);
  cacheSet(normalizeTitle(article.title), article);
}

export async function fetchWikiArticle(title: string, fetchImpl: typeof fetch = fetch): Promise<WikiArticle> {
  const key = normalizeTitle(title);
  const cached = articleCache.get(key);
  if (cached) return cached;
  const pending = pendingArticles.get(key);
  if (pending) return pending;
  if (pendingArticles.size >= 16) throw new Error('Wikipedia is busy. Try again shortly.');
  const request = requestArticle(title, fetchImpl);
  pendingArticles.set(key, request);
  try {
    return await request;
  } finally {
    pendingArticles.delete(key);
  }
}

async function requestArticle(title: string, fetchImpl: typeof fetch): Promise<WikiArticle> {
  const url =
    'https://en.wikipedia.org/w/api.php?action=parse&format=json&formatversion=2' +
    `&redirects=1&disableeditsection=1&disabletoc=1&prop=text&page=${encodeURIComponent(title)}`;

  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(10_000),
    headers: {
      'User-Agent': 'LekPartyGame/1.0 (https://github.com/party-game)',
    },
  });

  if (!response.ok) {
    throw new Error(`Wikipedia returned ${response.status}`);
  }

  const data = JSON.parse(await readLimitedText(response, 2 * 1024 * 1024)) as {
    error?: { info?: string };
    parse?: { title?: string; text?: string };
  };

  if (data.error || !data.parse?.title || typeof data.parse.text !== 'string') {
    throw new Error(data.error?.info ?? 'Article not found');
  }

  const { html, links } = sanitizeWikiHtml(data.parse.text);
  if (Buffer.byteLength(html) > 512 * 1024) throw new Error('Article too large');
  const article: WikiArticle = {
    title: data.parse.title,
    html,
    links,
  };

  setCachedArticle(title, article);
  return article;
}

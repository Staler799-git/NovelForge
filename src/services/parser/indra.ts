import { NovelParser, ContentError, cleanText, findCoverUrl, detectLanguage } from "./base";
import { decodeHtmlEntities } from "@/services/html";
import { AccessError } from "@/services/access";
import { sanitizeToXhtml, assertChapterContent } from "@/services/content";
import { cleanChapterElement, stripBoilerplateXhtml } from "@/services/clean";
import type { NovelMetadata, ParserChapter, CatalogResult, FetchOptions } from "@/types";

// Indra's public page embeds the full, oldest-first catalog as JSON. Do not
// execute site JavaScript: extract just the JSON array and parse it as data.
function embeddedList(html: string): unknown[] | null {
  const match = /\bTD_Story_Chapters\s*=\s*\[/.exec(html);
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) {
      try { const value: unknown = JSON.parse(html.slice(start, i + 1)); return Array.isArray(value) ? value : null; }
      catch { return null; }
    }
  }
  return null;
}
function declaredCount(doc: Document): number | undefined {
  const text = cleanText(doc.body?.textContent ?? "");
  const m = text.match(/([\d,]+)\s+chapters?\s+total\b/i) ?? text.match(/\btotal\s*:?\s*([\d,]+)\s+chapters?\b/i) ?? text.match(/[\d,]+\s+of\s+([\d,]+)\s+read\b/i);
  const n = m ? Number(m[1].replace(/,/g, "")) : 0;
  return n > 0 && Number.isSafeInteger(n) ? n : undefined;
}
function canonicalUrl(url: string): string {
  const u = new URL(url);
  if (u.hostname.replace(/^www\./, "") === "indratranslations.com") u.pathname = u.pathname.replace(/^\/series\/([^/]+)\/?$/, "/$1/");
  return u.href;
}
function chapterUrl(link: string, base: string): string | null {
  try {
    if (!link.trim()) return null;
    const url = new URL(link, base);
    if (!/^https?:$/.test(url.protocol) || url.hostname.replace(/^www\./, "") !== new URL(base).hostname.replace(/^www\./, "")) return null;
    url.hash = "";
    for (const key of Array.from(url.searchParams.keys())) if (/^(utm(?:_.+)?|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    url.hostname = url.hostname.replace(/^www\./, "");
    if (url.href === new URL(base).href) return null;
    return url.href;
  } catch { return null; }
}

export class IndraParser extends NovelParser {
  readonly name = "Indra Translations";
  readonly maxConcurrency = 1;
  readonly allowFast = false;
  canHandle(url: string): boolean {
    try { return new URL(url).hostname.replace(/^www\./, "") === "indratranslations.com"; } catch { return false; }
  }
  async fetchMetadata(url: string, opts?: FetchOptions): Promise<NovelMetadata> {
    const sourceUrl = canonicalUrl(url);
    const doc = this.parseHtml(await this.fetchHtml(sourceUrl, opts));
    const title = cleanText(doc.querySelector("h1.story-main-title, .post-title h1, h1")?.textContent ?? "");
    const author = cleanText(doc.querySelector(".author-content a, [itemprop=author]")?.textContent ?? "");
    const description = cleanText(doc.querySelector("#story-synopsis, .summary__content")?.textContent ?? "") || undefined;
    return { title, author, description, language: detectLanguage(doc, `${title} ${description ?? ""}`), coverUrl: findCoverUrl(doc, sourceUrl), sourceUrl, sourceDomain: new URL(sourceUrl).hostname, sourceName: "Indra Translations", declaredChapters: declaredCount(doc) };
  }
  async fetchChapterList(url: string, opts?: FetchOptions): Promise<ParserChapter[]> { return (await this.fetchCatalog(url, opts)).chapters; }
  async fetchCatalog(url: string, opts?: FetchOptions): Promise<CatalogResult> {
    const base = canonicalUrl(url);
    const html = await this.fetchHtml(base, opts);
    const doc = this.parseHtml(html);
    const declaredTotal = declaredCount(doc);
    const data = embeddedList(html);
    const chapters: ParserChapter[] = [];
    const seen = new Set<string>();
    let malformed = false;
    const add = (link: string, title: string, access: ParserChapter["access"]) => {
      const href = chapterUrl(link, base);
      const name = cleanText(title);
      if (!href || !name) { malformed = true; return; }
      const identity = href.replace(/\/$/, "");
      if (seen.has(identity)) return;
      seen.add(identity); chapters.push({ url: href, title: name, orderIndex: chapters.length, access });
    };
    if (data) {
      for (const value of data) {
        if (!value || typeof value !== "object") { malformed = true; continue; }
        const entry = value as Record<string, unknown>;
        const vip = entry.vip;
        const access = vip === 0 || vip === "0" ? "free" : vip === 1 || vip === "1" ? "paid" : "unknown";
        add(typeof entry.link === "string" ? entry.link : "", typeof entry.title === "string" ? decodeHtmlEntities(entry.title) : "", access);
      }
    } else {
      const links = Array.from(doc.querySelectorAll("#chapter-list-container .chapter-item-wrapper a[href], #chapter-list-container a.chap-item, li.wp-manga-chapter a:not([title])"));
      for (const a of links.reverse()) {
        const title = a.querySelector(".text-truncate")?.textContent ?? a.textContent ?? "";
        const paid = !!a.querySelector(".chap-price-badge") || !!a.closest(".chapter-item-wrapper")?.querySelector(".chap-price-badge");
        add(a.getAttribute("href") ?? "", title, paid ? "paid" : "unknown");
      }
    }
    const complete = !!data && !malformed && declaredTotal !== undefined && chapters.length === declaredTotal;
    const knownIncomplete = !!declaredTotal && chapters.length !== declaredTotal;
    const warnings = malformed ? ["Některé položky katalogu se nepodařilo načíst."] : [];
    opts?.onProgress?.({ pagesLoaded: 1, chaptersFound: chapters.length });
    return { chapters, pagesLoaded: 1, declaredTotal, complete, completeness: complete ? "complete" : knownIncomplete ? "incomplete" : "unverified", aborted: false, warnings };
  }
  async fetchChapter(url: string, opts?: FetchOptions): Promise<{ title: string; html: string }> {
    const doc = this.parseHtml(await this.fetchHtml(url, opts));
    const title = cleanText(doc.querySelector("h1#chapter-heading, h3.chapter-name, h1")?.textContent ?? "Kapitola");
    const source = doc.querySelector("#chapter-content-text, .reading-content .text-left, .reading-content, .chapter-content");
    if (!source) throw new ContentError("Na stránce nebyl nalezen text kapitoly");
    const clone = source.cloneNode(true) as Element;
    const text = cleanText(clone.textContent ?? "");
    if (/\b(vip chapter|premium chapter|locked chapter)\b/i.test(text) && /\b(log\s*in|sign\s*in|purchase|unlock|buy)\b/i.test(text)) throw new AccessError("translation-locked", "Kapitola je zamčená; přihlaste se nebo ji odemkněte na webu.");
    clone.querySelectorAll("script, style, ins, iframe, noscript, button.para-comment-badge, div.story-chapter-notice, .td-copy-honeypot, .td-ad-container, .td-s-noise, .td-s-para-noise, .td-hidden-watermark, .td-canary-trap").forEach((e) => e.remove());
    const flow = clone.querySelector(".td-reading-flow");
    if (flow) {
      const children = Array.from(flow.children);
      if (children.length && children.every((e) => e.hasAttribute("data-order") && Number.isFinite(Number(e.getAttribute("data-order"))))) {
        children.sort((a, b) => Number(a.getAttribute("data-order")) - Number(b.getAttribute("data-order")));
        children.forEach((e) => { e.removeAttribute("style"); e.removeAttribute("data-order"); flow.appendChild(e); });
      } else if (children.some((e) => e.hasAttribute("data-order"))) {
        throw new ContentError("Pořadí odstavců kapitoly nelze spolehlivě určit", false);
      }
    }
    cleanChapterElement(clone);
    const html = stripBoilerplateXhtml(sanitizeToXhtml(clone.innerHTML)).html;
    assertChapterContent(html);
    return { title, html };
  }
}

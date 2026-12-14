import { beforeEach, describe, expect, it, vi } from "vitest";
import { IndraParser } from "@/services/parser/indra";
import { GenericNovelParser } from "@/services/parser/generic";
import { catalogStatus } from "@/pages/NewDownload";
import { getParser } from "@/services/parser/registry";

const host = "https://indratranslations.com";
const novel = `${host}/the-academys-sashimi-sword-master/`;
const responses: Record<string, string> = {};
vi.mock("@/services/http", async (original) => ({
  ...(await original<typeof import("@/services/http")>()),
  http: { get: vi.fn(async (url: string) => ({ url, ok: url in responses, status: url in responses ? 200 : 404, headers: {}, data: responses[url] ?? "" })) },
}));
const parser = new IndraParser();
beforeEach(() => { for (const k of Object.keys(responses)) delete responses[k]; });
function page(total: number, entries: unknown[], rendered = "") {
  return `<html><head><meta property="og:title" content="Indra Translations"></head><body><h1 class="story-main-title">The Academy’s Sashimi Sword Master</h1><span>Translator: Indra Team</span><div>${total} chapters total</div><div id="chapter-list-container">${rendered}</div><script>var TD_Story_Chapters = ${JSON.stringify(entries)};</script></body></html>`;
}
function entry(n: number, vip = 0) { return { num: n, title: `Chapter ${n}: Tale`, link: `${novel}chapter-${n}/`, vip }; }

describe("Indra Translations", () => {
  it("uses the registered parser, extracts heading and leaves translator out of author", async () => {
    responses[novel] = page(1, [entry(1)]);
    expect(getParser(novel)).toBeInstanceOf(IndraParser);
    expect(getParser(`${host}.evil.example/`)).not.toBeInstanceOf(IndraParser);
    const meta = await parser.fetchMetadata(novel);
    expect(meta).toMatchObject({ title: "The Academy’s Sashimi Sword Master", author: "", sourceName: "Indra Translations", sourceDomain: "indratranslations.com", declaredChapters: 1 });
  });
  it("reads the complete embedded list, keeps reading order, paid entries and deduplicates URLs", async () => {
    const entries = Array.from({ length: 637 }, (_, i) => entry(i, i < 484 ? 0 : 1));
    responses[novel] = page(637, [...entries, { ...entries[3], link: `${entries[3].link}?utm=x#test` }]);
    const cat = await parser.fetchCatalog(novel);
    expect(cat.chapters).toHaveLength(637);
    expect(cat.chapters[0].title).toBe("Chapter 0: Tale");
    expect(cat.chapters.at(-1)?.title).toBe("Chapter 636: Tale");
    expect(cat.chapters.filter((c) => c.access === "free")).toHaveLength(484);
    expect(cat.chapters.filter((c) => c.access === "paid")).toHaveLength(153);
    expect(catalogStatus(cat, cat.chapters.length)).toBe("complete");
  });
  it("reports ten consecutive chapters out of 637 as incomplete, not complete", async () => {
    responses[novel] = page(637, Array.from({ length: 10 }, (_, i) => entry(616 + i)));
    const cat = await parser.fetchCatalog(novel);
    expect(cat.chapters).toHaveLength(10);
    expect(cat.declaredTotal).toBe(637);
    expect(catalogStatus(cat, 10)).toBe("incomplete");
  });
  it("reads the displayed progress counter as the website total", async () => {
    responses[novel] = `<h1 class="story-main-title">Other book</h1><div>0 of 637 read · Ch. 636</div><script>TD_Story_Chapters = ${JSON.stringify([entry(0)])};</script>`;
    expect((await parser.fetchMetadata(novel)).declaredChapters).toBe(637);
    expect((await parser.fetchCatalog(novel)).completeness).toBe("incomplete");
  });
  it("fallback rendered list stays unverified without a declared total", async () => {
    responses[novel] = `<h1>Another novel</h1><div id="chapter-list-container">${[3, 2, 1].map((n) => `<div class="chapter-item-wrapper"><a href="/other/chapter-${n}/"><span class="text-truncate">Chapter ${n}</span>${n === 3 ? '<span class="chap-price-badge">15</span>' : ''}</a></div>`).join("")}</div>`;
    const cat = await parser.fetchCatalog(novel);
    expect(cat.chapters.map((c) => c.title)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
    expect(cat.chapters[2].access).toBe("paid");
    expect(catalogStatus(cat, 3)).toBe("unverified");
  });
  it("generic consecutive range does not prove completeness", async () => {
    responses[novel] = `<h1>Novel</h1>${Array.from({ length: 10 }, (_, i) => `<a href="/chapter-${616 + i}">Chapter ${616 + i}</a>`).join("")}`;
    const cat = await new GenericNovelParser().fetchCatalog(novel);
    expect(catalogStatus(cat, 10)).toBe("unverified");
    expect(catalogStatus({ ...cat, declaredTotal: 637 }, 10)).toBe("incomplete");
  });
  it("parses a free chapter in reading order, strips hidden decoys, and rejects a locked notice", async () => {
    const url = `${novel}chapter-1/`;
    const first = "First paragraph of this synthetic chapter. ".repeat(8);
    const second = "Second paragraph of this synthetic chapter. ".repeat(8);
    responses[url] = `<h1 id="chapter-heading">Chapter 1: Beginning</h1><div id="chapter-content-text"><div class="td-reading-flow"><p data-order="2">${second}</p><p class="td-s-para-noise">HIDDEN DECOY</p><p data-order="1">${first}<span class="td-s-noise">NOISE</span></p></div></div>`;
    const ch = await parser.fetchChapter(url);
    expect(ch.title).toBe("Chapter 1: Beginning");
    expect(ch.html.indexOf("First paragraph")).toBeLessThan(ch.html.indexOf("Second paragraph"));
    expect(ch.html).not.toMatch(/NOISE|DECOY/);
    responses[url] = `<div id="chapter-content-text">VIP chapter: please log in to unlock this chapter.</div>`;
    await expect(parser.fetchChapter(url)).rejects.toMatchObject({ kind: "translation-locked" });
  });
});

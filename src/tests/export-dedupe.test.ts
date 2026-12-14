import { describe, it, expect, vi } from "vitest";

vi.mock("@capacitor/camera", () => ({ Camera: {}, CameraResultType: {}, CameraSource: {} }));
import { dedupeByContent, selectVolumes } from "@/pages/EpubExport";

describe("vynechání duplicitního obsahu při exportu", () => {
  it("vynechá jen kapitoly se shodným otiskem obsahu a zachová pořadí", () => {
    const a = "aaaaaaaaaaaaaaaa";
    const b = "bbbbbbbbbbbbbbbb";
    const out = dedupeByContent([
      { orderIndex: 3, checksum: a, title: "1 Chapter 1 Named" },
      { orderIndex: 0, checksum: a, title: "001 Chapter 001" },
      { orderIndex: 1, checksum: b, title: "002 Chapter 002" },
      { orderIndex: 2, checksum: undefined, title: "no checksum" },
      { orderIndex: 4, checksum: "1234abcd", title: "legacy 8-char checksum" },
      { orderIndex: 5, checksum: "1234abcd", title: "legacy 8-char checksum again" },
    ]);
    expect(out.map((c) => c.orderIndex)).toEqual([0, 1, 2, 4, 5]);
  });

  it("stejné číslo v názvu samo o sobě duplicitou není", () => {
    const out = dedupeByContent([
      { orderIndex: 0, checksum: "1111111111111111", title: "Chapter 1" },
      { orderIndex: 1, checksum: "2222222222222222", title: "Chapter 1" },
    ]);
    expect(out).toHaveLength(2);
  });
});

describe("export svazků", () => {
  const chapters = Array.from({ length: 300 }, (_, orderIndex) => ({ orderIndex }));

  it.each([
    ["range", "1-110, 111-218, 219-300"],
    ["sizes", "110, 108, 82"],
  ] as const)("režim %s zachová celé pořadí při různých délkách svazků", (mode, input) => {
    const volumes = selectVolumes(chapters, mode, 50, input, 300);
    expect(volumes.map(({ chapters }) => chapters.length)).toEqual([110, 108, 82]);
    expect(volumes.flatMap(({ chapters }) => chapters)).toEqual(chapters);
  });

  it("chybějící stažená položka neposune hranice vlastních rozsahů", () => {
    const volumes = selectVolumes(chapters.filter(({ orderIndex }) => orderIndex !== 1), "range", 50, "1-2, 3-4", 300);
    expect(volumes.map(({ chapters }) => chapters.map(({ orderIndex }) => orderIndex))).toEqual([[0], [2, 3]]);
  });

  it.each(["1-110, 110-300", "1-110, invalid", "1-301"])("odmítne neplatný rozsah %s", (input) => {
    expect(() => selectVolumes(chapters, "range", 50, input, 300)).toThrow();
  });

  it("odmítne počty přesahující stažené kapitoly", () => {
    expect(() => selectVolumes(chapters, "sizes", 50, "110, 108, 83", 300)).toThrow(/Zbývá 82/);
  });
});

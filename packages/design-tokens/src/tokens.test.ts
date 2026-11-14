import { describe, expect, it } from "vitest";
import {
  avatarPalette,
  brand,
  buildTokensCss,
  contrastRatio,
  contrastRequirements,
  derived,
  type ThemeName,
  themes,
  WORDMARK_PATH,
} from "./index";

describe("brand palette", () => {
  it("matches the official brand hex values exactly", () => {
    expect(brand).toEqual({
      midnightIndigo: "#17182B",
      electricViolet: "#7465F5",
      livingCoral: "#FF758F",
      freshMint: "#56D8C2",
      softCloud: "#F7F7FC",
      deepSlate: "#25263B",
      mutedLavender: "#A7A9BC",
      white: "#FFFFFF",
    });
  });
});

describe("accessible contrast", () => {
  for (const theme of ["light", "dark"] as ThemeName[]) {
    describe(`${theme} theme`, () => {
      for (const req of contrastRequirements) {
        it(`${req.fg} on ${req.bg} ≥ ${req.min}:1 (${req.usage})`, () => {
          const ratio = contrastRatio(themes[theme][req.fg], themes[theme][req.bg]);
          expect(ratio).toBeGreaterThanOrEqual(req.min);
        });
      }
    });
  }

  it("documents why raw white-on-violet is not used for buttons", () => {
    expect(contrastRatio(brand.white, brand.electricViolet)).toBeLessThan(4.5);
    expect(contrastRatio(brand.white, derived.violetAction)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("avatar palette", () => {
  it("keeps white initials readable on every avatar colour", () => {
    for (const bg of avatarPalette)
      expect(contrastRatio(brand.white, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("tokens.css", () => {
  const css = buildTokensCss();
  it("defines light defaults, OS dark preference and forced themes", () => {
    expect(css).toContain(":root {");
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toContain(':root:not([data-theme="light"])');
  });
  it("respects reduced motion", () => {
    expect(css).toContain("prefers-reduced-motion: reduce");
  });
  it("emits every semantic token", () => {
    expect(css).toContain("--color-action-primary:");
    expect(css).toContain("--color-feedback-danger:");
  });
});

describe("wordmark", () => {
  it("is a single path covering four letters", () => {
    expect((WORDMARK_PATH.match(/M/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });
});

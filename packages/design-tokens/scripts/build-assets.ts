/**
 * Generates tokens.css and all brand SVG assets from the TypeScript sources.
 * Run with: pnpm brand:build
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brand } from "../src/colors";
import { buildTokensCss } from "../src/css";
import { appIconSvg, lockupSvg, symbolPalettes, symbolSvg, wordmarkSvg } from "../src/logo";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const brandDir = resolve(root, "brand");
const webApp = resolve(root, "apps/web/src/app");

mkdirSync(brandDir, { recursive: true });
mkdirSync(webApp, { recursive: true });

const files: Record<string, string> = {
  "veya-symbol.svg": symbolSvg(symbolPalettes.color),
  "veya-symbol-mono-dark.svg": symbolSvg(symbolPalettes.monoDark),
  "veya-symbol-mono-light.svg": symbolSvg(symbolPalettes.monoLight),
  "veya-wordmark-dark.svg": wordmarkSvg(brand.midnightIndigo),
  "veya-wordmark-light.svg": wordmarkSvg(brand.white),
  "veya-lockup-on-light.svg": lockupSvg(symbolPalettes.color, brand.midnightIndigo),
  "veya-lockup-on-dark.svg": lockupSvg(symbolPalettes.color, brand.white),
  "veya-lockup-mono-dark.svg": lockupSvg(symbolPalettes.monoDark, brand.midnightIndigo),
  "veya-lockup-mono-light.svg": lockupSvg(symbolPalettes.monoLight, brand.white),
  "veya-app-icon.svg": appIconSvg(1024),
};

for (const [name, content] of Object.entries(files)) {
  writeFileSync(resolve(brandDir, name), content);
}

// Favicon / icon used by Next.js file conventions (app/icon.svg).
writeFileSync(resolve(webApp, "icon.svg"), appIconSvg(512));

writeFileSync(resolve(here, "../tokens.css"), buildTokensCss());

console.log(`Wrote ${Object.keys(files).length} brand SVGs to brand/, app icon, and tokens.css`);

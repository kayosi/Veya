#!/usr/bin/env bash
# Rasterizes the brand SVGs to PNG (app icons, favicon, social-size symbol).
# Requires rsvg-convert (apt install librsvg2-bin / brew install librsvg).
set -euo pipefail
cd "$(dirname "$0")/.."

command -v rsvg-convert >/dev/null || { echo "rsvg-convert not found. Install librsvg." >&2; exit 1; }

out=brand/png
mkdir -p "$out"

for size in 1024 512 192 180; do
  rsvg-convert -w "$size" -h "$size" brand/veya-app-icon.svg -o "$out/veya-app-icon-$size.png"
done
rsvg-convert -w 32 -h 32 brand/veya-app-icon.svg -o "$out/favicon-32.png"
rsvg-convert -w 512 -h 512 brand/veya-symbol.svg -o "$out/veya-symbol-512.png"

# Next.js file-convention icon for iOS home screens.
cp "$out/veya-app-icon-180.png" apps/web/src/app/apple-icon.png

echo "Wrote PNGs to $out and apps/web/src/app/apple-icon.png"

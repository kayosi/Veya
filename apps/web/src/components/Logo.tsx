import { SYMBOL, symbolPalettes, WORDMARK, WORDMARK_PATH } from "@veya/design-tokens";

interface SymbolProps {
  size?: number;
  /** "color" = violet + coral. "mono" follows the surrounding text colour. */
  variant?: "color" | "mono";
  title?: string;
}

/** The V Connection symbol. Decorative unless `title` is provided. */
export function LogoSymbol({ size = 32, variant = "color", title }: SymbolProps) {
  const left = variant === "color" ? symbolPalettes.color.left : "currentColor";
  const right = variant === "color" ? symbolPalettes.color.right : "currentColor";
  const common = {
    fill: "none",
    strokeWidth: SYMBOL.strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox={SYMBOL.viewBox}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      <path d={SYMBOL.left} stroke={left} {...common} />
      <path d={SYMBOL.right} stroke={right} {...common} />
    </svg>
  );
}

interface LogoProps {
  height?: number;
  /** Symbol-only mark (e.g. in tight headers). */
  symbolOnly?: boolean;
}

/** Symbol + custom wordmark. The wordmark inherits the current text colour. */
export function Logo({ height = 28, symbolOnly = false }: LogoProps) {
  if (symbolOnly) return <LogoSymbol size={height} title="VEYA" />;
  const wmHeight = height * 0.62;
  const wmWidth = (WORDMARK.width / WORDMARK.height) * wmHeight;
  return (
    <span
      style={{ display: "inline-flex", alignItems: "center", gap: height * 0.3 }}
      role="img"
      aria-label="VEYA"
    >
      <LogoSymbol size={height} />
      <svg
        width={wmWidth}
        height={wmHeight}
        viewBox={WORDMARK.viewBox}
        aria-hidden="true"
        focusable="false"
      >
        <path
          d={WORDMARK_PATH}
          fill="none"
          stroke="currentColor"
          strokeWidth={WORDMARK.strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

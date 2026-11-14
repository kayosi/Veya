import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/cx";
import styles from "./Button.module.css";

type Variant = "primary" | "secondary" | "ghost";
type Size = "md" | "lg";

interface Shared {
  variant?: Variant;
  size?: Size;
  /** Full width (typical for mobile primary actions). */
  block?: boolean;
  children: ReactNode;
}

const classes = (v: Variant, s: Size, block: boolean, extra?: string) =>
  cx(styles.button, styles[v], styles[s], block && styles.block, extra);

export interface ButtonProps
  extends Shared,
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** Shows a spinner and blocks repeat activation while an action is in flight. */
  loading?: boolean;
}

export function Button({
  variant = "primary",
  size = "md",
  block = false,
  loading = false,
  disabled,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={classes(variant, size, block, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className={styles.spinner} aria-hidden="true" /> : null}
      <span>{children}</span>
    </button>
  );
}

export interface ButtonLinkProps
  extends Shared,
    Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children" | "href"> {
  href: string;
}

export function ButtonLink({
  variant = "primary",
  size = "md",
  block = false,
  className,
  children,
  href,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link href={href} className={classes(variant, size, block, className)} {...rest}>
      <span>{children}</span>
    </Link>
  );
}

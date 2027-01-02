import type { ButtonHTMLAttributes, ComponentPropsWithoutRef } from "react";
import Link from "next/link";
import { joinClassNames } from "./a11yHelpers";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "outline" | "light" | "ghost";
export type ButtonSize = "sm" | "md";

export interface ButtonStyleProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    ButtonStyleProps {}

export type ButtonLinkProps = Omit<
  ComponentPropsWithoutRef<typeof Link>,
  "className"
> &
  ButtonStyleProps & {
    className?: string;
  };

function resolveButtonClassName({
  variant = "primary",
  size = "md",
  fullWidth = false,
  className,
}: ButtonStyleProps & { className?: string }): string {
  return joinClassNames(
    styles.button,
    styles[variant],
    styles[size],
    fullWidth && styles.fullWidth,
    className
  );
}

/**
 * Accessible native `<button>` primitive (defaults to `type="button"`).
 * Use `ButtonLink` for navigation CTAs so links stay `<a>` and actions stay `<button>`.
 */
export function Button({
  type = "button",
  variant = "primary",
  size = "md",
  fullWidth = false,
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={resolveButtonClassName({ variant, size, fullWidth, className })}
      {...rest}
    />
  );
}

/**
 * Navigation CTA styled identically to `Button`, rendering a semantic `next/link` `<a>`.
 */
export function ButtonLink({
  variant = "primary",
  size = "md",
  fullWidth = false,
  className,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link
      className={resolveButtonClassName({ variant, size, fullWidth, className })}
      {...rest}
    />
  );
}

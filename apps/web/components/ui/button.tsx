import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentPropsWithoutRef, ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary:
    'bg-accent text-accent-ink hover:bg-accent-hover border border-accent font-semibold shadow-sm',
  secondary: 'bg-elevated text-ink-primary hover:bg-subtle border border-line-strong font-medium',
  ghost:
    'bg-transparent text-ink-secondary hover:text-ink-primary hover:bg-subtle/70 border border-transparent font-medium',
  danger: 'bg-wicket/15 text-wicket hover:bg-wicket/25 border border-wicket/35 font-medium',
};

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: 'h-9 px-3.5 text-xs rounded-lg gap-1.5',
  md: 'h-10 px-4.5 text-sm rounded-lg gap-2',
  lg: 'h-11 px-5.5 text-sm sm:text-base rounded-lg gap-2',
};

function getButtonClasses(
  variant: ButtonVariant,
  size: ButtonSize,
  className?: string | undefined,
): string {
  return cn(
    'inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-colors duration-150',
    'disabled:cursor-not-allowed disabled:opacity-55',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    className,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant | undefined;
  readonly size?: ButtonSize | undefined;
  readonly isLoading?: boolean | undefined;
  readonly leftIcon?: ReactNode;
  readonly rightIcon?: ReactNode;
}

export function Button({
  variant = 'primary',
  size = 'md',
  isLoading = false,
  leftIcon,
  rightIcon,
  className,
  disabled,
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || isLoading}
      className={getButtonClasses(variant, size, className)}
      {...props}
    >
      {isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : leftIcon}
      <span>{children}</span>
      {!isLoading ? rightIcon : null}
    </button>
  );
}

export interface ButtonLinkProps extends Omit<ComponentPropsWithoutRef<typeof Link>, 'href'> {
  readonly href: string;
  readonly variant?: ButtonVariant | undefined;
  readonly size?: ButtonSize | undefined;
  readonly leftIcon?: ReactNode;
  readonly rightIcon?: ReactNode;
}

export function ButtonLink({
  href,
  variant = 'primary',
  size = 'md',
  leftIcon,
  rightIcon,
  className,
  children,
  ...props
}: ButtonLinkProps) {
  return (
    <Link href={href} className={getButtonClasses(variant, size, className)} {...props}>
      {leftIcon}
      <span>{children}</span>
      {rightIcon}
    </Link>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly label: string;
  readonly variant?: Exclude<ButtonVariant, 'primary'> | undefined;
  readonly size?: ButtonSize | undefined;
}

const ICON_SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: 'h-8 w-8 rounded-md',
  md: 'h-10 w-10 rounded-lg',
  lg: 'h-11 w-11 rounded-lg',
};

export function IconButton({
  label,
  variant = 'secondary',
  size = 'md',
  className,
  type = 'button',
  children,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center transition-colors duration-150',
        'disabled:cursor-not-allowed disabled:opacity-50',
        VARIANT_CLASSES[variant],
        ICON_SIZE_CLASSES[size],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

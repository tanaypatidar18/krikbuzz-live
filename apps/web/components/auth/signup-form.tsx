'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Check, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { cn } from '@/lib/cn';
import { evaluatePasswordStrength, isValidEmail } from '@/lib/validation';
import { Button, FormField, IconButton, Input } from '@/components/ui';
import { AuthShell } from './auth-shell';

interface SignupErrors {
  name?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export function SignupForm() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errors, setErrors] = useState<SignupErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);

  const strength = evaluatePasswordStrength(password);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDemoNotice(null);

    const nextErrors: SignupErrors = {};
    if (!name.trim()) {
      nextErrors.name = 'Full name is required.';
    } else if (name.trim().length < 2) {
      nextErrors.name = 'Name must be at least 2 characters.';
    }

    if (!email.trim()) {
      nextErrors.email = 'Email address is required.';
    } else if (!isValidEmail(email)) {
      nextErrors.email = 'Enter a valid email address.';
    }

    if (!password) {
      nextErrors.password = 'Password is required.';
    } else if (password.length < 8) {
      nextErrors.password = 'Password must be at least 8 characters.';
    }

    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Please confirm your password.';
    } else if (confirmPassword !== password) {
      nextErrors.confirmPassword = 'Passwords do not match.';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setIsSubmitting(true);
    window.setTimeout(() => {
      setIsSubmitting(false);
      setDemoNotice(
        'Form validated cleanly. Account creation and password hashing connect in Phase 3.',
      );
    }, 500);
  };

  return (
    <AuthShell
      title="Create your account"
      description="Join Krikbuzz Live to lock over predictions, chat with fans, and save your rank."
      footer={
        <span>
          Already have an account?{' '}
          <Link href="/login" className="font-semibold text-accent hover:underline">
            Log in
          </Link>
        </span>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <FormField id="signup-name" label="Full name" error={errors.name} required>
          <Input
            id="signup-name"
            name="name"
            type="text"
            autoComplete="name"
            placeholder="Your display name"
            value={name}
            hasError={Boolean(errors.name)}
            aria-describedby={errors.name ? 'signup-name-error' : undefined}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors((prev) => ({ ...prev, name: '' }));
            }}
          />
        </FormField>

        <FormField id="signup-email" label="Email address" error={errors.email} required>
          <Input
            id="signup-email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            hasError={Boolean(errors.email)}
            aria-describedby={errors.email ? 'signup-email-error' : undefined}
            onChange={(event) => {
              setEmail(event.target.value);
              if (errors.email) setErrors((prev) => ({ ...prev, email: '' }));
            }}
          />
        </FormField>

        <FormField id="signup-password" label="Password" error={errors.password} required>
          <div className="relative">
            <Input
              id="signup-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="At least 8 characters"
              value={password}
              hasError={Boolean(errors.password)}
              aria-describedby={
                errors.password ? 'signup-password-error' : 'signup-password-strength'
              }
              className="pr-11"
              onChange={(event) => {
                setPassword(event.target.value);
                if (errors.password) setErrors((prev) => ({ ...prev, password: '' }));
              }}
            />
            <IconButton
              label={showPassword ? 'Hide password' : 'Show password'}
              variant="ghost"
              size="sm"
              className="absolute top-1/2 right-1.5 -translate-y-1/2 text-ink-muted hover:text-ink-primary"
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" aria-hidden="true" />
              )}
            </IconButton>
          </div>
        </FormField>

        {/* Password strength guidance */}
        <div
          id="signup-password-strength"
          className="space-y-2 rounded-lg border border-line bg-canvas/55 p-3"
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-ink-muted">Password strength</span>
            <span
              className={cn(
                'font-semibold',
                strength.score >= 3
                  ? 'text-accent'
                  : strength.score === 2
                    ? 'text-extra'
                    : strength.score === 1
                      ? 'text-wicket'
                      : 'text-ink-muted',
              )}
            >
              {strength.label}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5" aria-hidden="true">
            {[1, 2, 3, 4].map((bar) => (
              <div
                key={bar}
                className={cn(
                  'h-1 rounded-full transition-colors',
                  strength.score >= bar
                    ? strength.score >= 3
                      ? 'bg-accent'
                      : strength.score === 2
                        ? 'bg-extra'
                        : 'bg-wicket'
                    : 'bg-elevated',
                )}
              />
            ))}
          </div>
          <ul className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-ink-muted">
            {[
              { ok: strength.checks.length, label: '8+ characters' },
              { ok: strength.checks.upperLower, label: 'Upper & lowercase' },
              { ok: strength.checks.number, label: 'At least one number' },
              { ok: strength.checks.symbol, label: 'Special character' },
            ].map((item) => (
              <li
                key={item.label}
                className={cn('inline-flex items-center gap-1', item.ok && 'text-accent')}
              >
                <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                {item.label}
              </li>
            ))}
          </ul>
        </div>

        <FormField
          id="signup-confirm"
          label="Confirm password"
          error={errors.confirmPassword}
          required
        >
          <div className="relative">
            <Input
              id="signup-confirm"
              name="confirmPassword"
              type={showConfirm ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Re-enter your password"
              value={confirmPassword}
              hasError={Boolean(errors.confirmPassword)}
              aria-describedby={errors.confirmPassword ? 'signup-confirm-error' : undefined}
              className="pr-11"
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                if (errors.confirmPassword) {
                  setErrors((prev) => ({ ...prev, confirmPassword: '' }));
                }
              }}
            />
            <IconButton
              label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
              variant="ghost"
              size="sm"
              className="absolute top-1/2 right-1.5 -translate-y-1/2 text-ink-muted hover:text-ink-primary"
              onClick={() => setShowConfirm((prev) => !prev)}
            >
              {showConfirm ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" aria-hidden="true" />
              )}
            </IconButton>
          </div>
        </FormField>

        <Button
          type="submit"
          variant="primary"
          size="lg"
          isLoading={isSubmitting}
          className="mt-2 w-full"
        >
          {isSubmitting ? 'Validating...' : 'Create account'}
        </Button>

        {demoNotice ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-accent-border bg-accent-soft px-3.5 py-2.5 text-xs text-ink-primary"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span>{demoNotice}</span>
          </div>
        ) : null}
      </form>
    </AuthShell>
  );
}

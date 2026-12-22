'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AlertCircle, Check, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { ApiClientError, signupWithApi } from '@/lib/api/auth';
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
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errors, setErrors] = useState<SignupErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const strength = evaluatePasswordStrength(password);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSuccessMessage(null);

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
    } else if (strength.score < 4) {
      nextErrors.password =
        'Password must be 8+ characters with uppercase, lowercase, number, and special character.';
    }

    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Please confirm your password.';
    } else if (confirmPassword !== password) {
      nextErrors.confirmPassword = 'Passwords do not match.';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setIsSubmitting(true);
    try {
      const result = await signupWithApi({
        name: name.trim(),
        email: email.trim().toLowerCase(),
        password,
      });
      setSuccessMessage(`Account created for ${result.user.name}. Redirecting...`);
      router.push('/match/demo');
    } catch (error) {
      if (error instanceof ApiClientError) {
        if (error.fieldErrors) {
          setErrors({
            ...(error.fieldErrors.name?.[0] ? { name: error.fieldErrors.name[0] } : {}),
            ...(error.fieldErrors.email?.[0] ? { email: error.fieldErrors.email[0] } : {}),
            ...(error.fieldErrors.password?.[0] ? { password: error.fieldErrors.password[0] } : {}),
          });
        }
        setFormError(error.message);
      } else {
        setFormError(
          'Unable to reach the authentication server. Confirm the API is running and try again.',
        );
      }
    } finally {
      setIsSubmitting(false);
    }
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
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4" noValidate>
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
              if (formError) setFormError(null);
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
              if (formError) setFormError(null);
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
                if (formError) setFormError(null);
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
                if (formError) setFormError(null);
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

        {formError ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-wicket/35 bg-wicket/10 px-3.5 py-2.5 text-xs text-ink-primary"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-wicket" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        ) : null}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          isLoading={isSubmitting}
          className="mt-2 w-full"
        >
          {isSubmitting ? 'Creating account...' : 'Create account'}
        </Button>

        {successMessage ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-accent-border bg-accent-soft px-3.5 py-2.5 text-xs text-ink-primary"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span>{successMessage}</span>
          </div>
        ) : null}
      </form>
    </AuthShell>
  );
}

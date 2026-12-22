'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { ApiClientError, loginWithApi } from '@/lib/api/auth';
import { isValidEmail } from '@/lib/validation';
import { Button, FormField, IconButton, Input } from '@/components/ui';
import { AuthShell } from './auth-shell';

interface LoginErrors {
  email?: string;
  password?: string;
}

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<LoginErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSuccessMessage(null);

    const nextErrors: LoginErrors = {};
    if (!email.trim()) {
      nextErrors.email = 'Email address is required.';
    } else if (!isValidEmail(email)) {
      nextErrors.email = 'Enter a valid email address.';
    }

    if (!password) {
      nextErrors.password = 'Password is required.';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setIsSubmitting(true);
    try {
      const result = await loginWithApi({
        email: email.trim().toLowerCase(),
        password,
      });
      setSuccessMessage(`Signed in as ${result.user.name}. Redirecting...`);
      router.push('/match/demo');
    } catch (error) {
      if (error instanceof ApiClientError) {
        if (error.fieldErrors) {
          setErrors({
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
      title="Welcome back"
      description="Sign in to track predictions, climb the leaderboard, and join match chat."
      footer={
        <span>
          New to Krikbuzz Live?{' '}
          <Link href="/signup" className="font-semibold text-accent hover:underline">
            Create an account
          </Link>
        </span>
      }
    >
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4" noValidate>
        <FormField id="login-email" label="Email address" error={errors.email} required>
          <Input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            hasError={Boolean(errors.email)}
            aria-describedby={errors.email ? 'login-email-error' : undefined}
            onChange={(event) => {
              setEmail(event.target.value);
              if (errors.email) setErrors((prev) => ({ ...prev, email: '' }));
              if (formError) setFormError(null);
            }}
          />
        </FormField>

        <FormField id="login-password" label="Password" error={errors.password} required>
          <div className="relative">
            <Input
              id="login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="Enter your password"
              value={password}
              hasError={Boolean(errors.password)}
              aria-describedby={errors.password ? 'login-password-error' : undefined}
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
          {isSubmitting ? 'Signing in...' : 'Log in'}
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

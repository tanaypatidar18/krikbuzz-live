import type { Metadata } from 'next';
import { LoginForm } from '@/components/auth/login-form';

export const metadata: Metadata = {
  title: 'Log in',
  description: 'Sign in form preview for Krikbuzz Live.',
};

export default function LoginPage() {
  return <LoginForm />;
}

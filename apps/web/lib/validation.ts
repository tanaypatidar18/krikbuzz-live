const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

export interface PasswordStrength {
  readonly score: 0 | 1 | 2 | 3 | 4;
  readonly label: 'Empty' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  readonly checks: {
    readonly length: boolean;
    readonly upperLower: boolean;
    readonly number: boolean;
    readonly symbol: boolean;
  };
}

export function evaluatePasswordStrength(password: string): PasswordStrength {
  if (!password) {
    return {
      score: 0,
      label: 'Empty',
      checks: { length: false, upperLower: false, number: false, symbol: false },
    };
  }

  const checks = {
    length: password.length >= 8,
    upperLower: /[a-z]/.test(password) && /[A-Z]/.test(password),
    number: /\d/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };

  const count =
    Number(checks.length) +
    Number(checks.upperLower) +
    Number(checks.number) +
    Number(checks.symbol);

  if (count <= 1) return { score: 1, label: 'Weak', checks };
  if (count === 2) return { score: 2, label: 'Fair', checks };
  if (count === 3) return { score: 3, label: 'Good', checks };
  return { score: 4, label: 'Strong', checks };
}

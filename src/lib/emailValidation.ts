/**
 * Strict Gmail-only email validation & canonicalization helpers.
 * Blocks all non-@gmail.com domains AND blocks Gmail '+' alias tricks
 * (e.g. "chinedu.okafor.ng+1798165363@gmail.com").
 */

export const STRICT_GMAIL_REGEX = /^[a-z0-9.]+@gmail\.com$/i;

export const GMAIL_ONLY_ERROR_MESSAGE =
  'Only standard @gmail.com email addresses are allowed. Plus aliases (e.g. name+123@gmail.com) and non-Gmail providers are permanently blocked.';

export const EMAIL_CONFIRMATION_REQUIRED_MESSAGE =
  'Please confirm your Gmail address using the verification link sent to your inbox before accessing your account.';

export const BANNED_ACCOUNT_MESSAGE =
  'This account has been permanently banned for violating platform policies.';

export function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

export function isStrictGmail(email?: string | null): boolean {
  const clean = normalizeEmail(email);
  if (!clean) return false;
  if (clean.includes('+')) return false;
  if (!clean.endsWith('@gmail.com')) return false;
  const local = clean.slice(0, -'@gmail.com'.length);
  if (!local || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return false;
  }
  return STRICT_GMAIL_REGEX.test(clean);
}

/**
 * Returns the canonical Gmail identity by stripping '+tag' and removing dots
 * in the local part (since Gmail treats both as the same inbox).
 * Example: "chinedu.okafor.ng+1798165363@gmail.com" -> "chineduokaforng@gmail.com"
 */
export function canonicalizeGmail(email?: string | null): string {
  const clean = normalizeEmail(email);
  const atIndex = clean.indexOf('@');
  if (atIndex === -1) return clean;
  let local = clean.slice(0, atIndex);
  let domain = clean.slice(atIndex + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  const plusIndex = local.indexOf('+');
  if (plusIndex !== -1) local = local.slice(0, plusIndex);
  if (domain === 'gmail.com') {
    local = local.replace(/\./g, '');
  }
  return `${local}@${domain}`;
}

export function validateAccountEmail(email?: string | null): { valid: boolean; error?: string } {
  const clean = normalizeEmail(email);
  if (!clean) {
    return { valid: false, error: 'Please enter your @gmail.com email address.' };
  }
  if (clean.includes('+')) {
    return {
      valid: false,
      error: 'Gmail plus aliases (e.g. name+123@gmail.com) are not allowed. Please use your primary @gmail.com address.',
    };
  }
  if (!isStrictGmail(clean)) {
    return { valid: false, error: GMAIL_ONLY_ERROR_MESSAGE };
  }
  return { valid: true };
}

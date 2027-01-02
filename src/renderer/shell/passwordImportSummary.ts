import type { PasswordImportResult } from '../../shared/browserImport';
import { formatCount, t } from './i18n';

export const csvWarning = 'Anyone with this file can read your passwords. Keep it private.';

export function passwordImportSummary(result: PasswordImportResult) {
  const count = (label: string, value: number) => t(label).replace('{count}', formatCount(value));
  const lines = [count('Passwords added: {count}', result.added)];
  if (result.duplicates) lines.push(count('Already saved: {count}', result.duplicates));
  if (result.conflicts) lines.push(count('Different passwords for the same login skipped: {count}', result.conflicts));
  if (result.invalid) lines.push(count('Invalid rows skipped: {count}', result.invalid));
  const note = result.conflicts || result.invalid || !result.added
    ? t('Check your logins in the original password manager.') + ' ' + t(csvWarning)
    : t('Verify your saved passwords, then delete the readable CSV file.');
  return { lines, note };
}

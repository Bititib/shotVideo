import { sqlite } from '../db/index.js';

export const AUTO_REFUND_UNCONFIRMED_SUBMISSION_KEY = 'auto_refund_unconfirmed_submission';

/**
 * Controls whether submissions that fail BEFORE obtaining any upstream task ID
 * (and have no receipt-recovery protocol) immediately fail and auto-refund
 * instead of holding funds in manual `review` ("待核实").
 *
 * - Production / normal server runtime: enabled (`true`) by default and seeded in `settings`.
 * - Admin UI (`/admin/billing-review`): can be toggled via `settings` key `auto_refund_unconfirmed_submission`.
 * - Isolated Vitest unit tests that wipe `settings`: defaults to `false` unless explicitly set in `settings`
 *   or `AUTO_REFUND_UNCONFIRMED_SUBMISSION=true`, preserving legacy manual-reconciliation tests.
 */
export function shouldAutoRefundUnconfirmedSubmission(): boolean {
  if (process.env.AUTO_REFUND_UNCONFIRMED_SUBMISSION === 'true') return true;
  if (process.env.AUTO_REFUND_UNCONFIRMED_SUBMISSION === 'false') return false;
  try {
    const row = sqlite
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(AUTO_REFUND_UNCONFIRMED_SUBMISSION_KEY) as { value?: string } | undefined;
    if (row?.value === 'true') return true;
    if (row?.value === 'false') return false;
  } catch {
    // settings table may not be initialized yet
  }
  return !process.env.VITEST;
}

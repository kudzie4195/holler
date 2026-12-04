/**
 * Round 49: HOLLER_FEEDBACK_WIDGET, the site feedback form. Off unless "1", "true", "on" or "yes" (any case). Off: no button on any page,
 * /feedback and /es/feedback answer 404 (proxy.ts, like an unknown path), POST /api/site-feedback answers 404, /app/owner/feedback is a 404
 * for everyone, the health email has no feedback line and the privacy page is what it was (tests/r49/off-snapshots.test.ts).
 *
 * Server only: the layouts decide on the server and render the client button only while it is on; the button never reads it, so it is
 * NOT in lib/build-switches.ts INLINED_SWITCHES. The layouts are prerendered, so a change takes effect with the next deployment.
 */
export const FEEDBACK_WIDGET_FLAG = 'HOLLER_FEEDBACK_WIDGET';

export function feedbackWidgetEnabled(value: string | undefined = process.env.HOLLER_FEEDBACK_WIDGET): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}

/** The two form pages (no JavaScript needed). */
export const FEEDBACK_PATH = '/feedback';
export const FEEDBACK_PATH_ES = '/es/feedback';
/** Where both forms post. The owner view's path is lib/signals/manual-bids/owner-id.ts OWNER_FEEDBACK_PATH. */
export const FEEDBACK_API = '/api/site-feedback';

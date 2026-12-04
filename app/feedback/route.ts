import { feedbackFormPage } from '@/lib/site-feedback/page-route';

/**
 * Round 49: GET /feedback, the feedback form as one complete HTML page that works with JavaScript off (lib/site-feedback/html.ts says why
 * it is not a React page). HOLLER_FEEDBACK_WIDGET off: proxy.ts answers 404 first; this is the backstop. Spanish: app/es/feedback/route.ts.
 */
export async function GET(req: Request) {
  return feedbackFormPage(req, 'en');
}

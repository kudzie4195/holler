import { feedbackFormPage } from '@/lib/site-feedback/page-route';

/** Round 49: GET /es/feedback, the Spanish twin of /feedback (app/feedback/route.ts). */
export async function GET(req: Request) {
  return feedbackFormPage(req, 'es');
}

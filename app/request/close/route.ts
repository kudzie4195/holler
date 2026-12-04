import { requestDeps } from '@/lib/requests/deps';
import { closeAnswer, closeAnswerV2, closeStep, closeStepV2, langFrom, tokenFrom } from '@/lib/requests/pages';
import { expireRequestPages } from '@/lib/requests/cache';
import { closeRequest, type CloseResult } from '@/lib/requests/service';
import { requestsV2Enabled } from '@/lib/requests/v2-switch';

/**
 * Close (resident) and remove (site owner) share this link. GET shows a button; POST closes, deletes the stored email address and
 * description, expires the public record and the cached pages that listed it. The same link is in every email for a request.
 * Round 47 (HOLLER_REQUESTS_V2 on): the pages are in the resident's language and link back to the status page, whose Close and Remove
 * buttons post here directly.
 */
export function GET(req: Request) {
  const url = new URL(req.url);
  const token = tokenFrom(url.searchParams.get('token'));
  if (requestsV2Enabled()) return closeStepV2(token, { lang: langFrom(url.searchParams.get('lang')) });
  return closeStep(token);
}

export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const token = tokenFrom(form?.get('token'));
  let result: CloseResult;
  try {
    result = await closeRequest(requestDeps(), token);
  } catch {
    result = { state: 'error' };
  }
  // Cached pages that list a request are tagged; expire them now so the ended request is gone on the next visit (their own lifetime
  // is 15 minutes at most either way).
  if (result.state === 'closed' || result.state === 'removed' || result.state === 'already_closed') expireRequestPages();
  if (requestsV2Enabled()) return closeAnswerV2(result, { lang: result.lang ?? langFrom(new URL(req.url).searchParams.get('lang')), statusUrl: result.statusUrl ?? null });
  return closeAnswer(result);
}

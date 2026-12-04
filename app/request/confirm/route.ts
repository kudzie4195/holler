import { requestDeps } from '@/lib/requests/deps';
import { confirmAnswer, confirmAnswerV2, confirmStep, confirmStepV2, langFrom, tokenFrom } from '@/lib/requests/pages';
import { confirmRequest, type ConfirmResult } from '@/lib/requests/service';
import { requestsV2Enabled } from '@/lib/requests/v2-switch';

/**
 * GET shows a button (email scanners open links); POST marks the request open, publishes it and matches it.
 * Round 47 (HOLLER_REQUESTS_V2 on): the pages are in the resident's language (?lang=es on the link) and link to the status page.
 */
export function GET(req: Request) {
  const url = new URL(req.url);
  const token = tokenFrom(url.searchParams.get('token'));
  if (requestsV2Enabled()) return confirmStepV2(token, { lang: langFrom(url.searchParams.get('lang')) });
  return confirmStep(token);
}

export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const token = tokenFrom(form?.get('token'));
  let result: ConfirmResult;
  try {
    result = await confirmRequest(requestDeps(), token);
  } catch {
    result = { state: 'error' };
  }
  if (requestsV2Enabled()) {
    const lang = 'lang' in result && result.lang ? result.lang : langFrom(new URL(req.url).searchParams.get('lang'));
    return confirmAnswerV2(result, { lang, statusUrl: 'statusUrl' in result ? result.statusUrl : null });
  }
  return confirmAnswer(result);
}

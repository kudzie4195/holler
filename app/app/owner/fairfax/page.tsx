import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Notice } from '@/components/notice';
import { ownerGate } from '@/lib/signals/manual-bids/owner';
import { fairfaxUploadOn } from '@/lib/signals/fairfax-upload-service';
import { FAIRFAX_HEADERS, FAIRFAX_PORTAL, FAIRFAX_REQUIRED } from '@/lib/signals/fairfax-upload';
import { OwnerBidsNav } from '../bids/owner-nav';
import { FairfaxForm } from './upload-form';

export const metadata: Metadata = {
  title: 'Fairfax permits upload',
  robots: { index: false, follow: false },
};

/**
 * Round 48: the owner uploads the weekly Fairfax County permit export (HOLLER_FAIRFAX_UPLOAD_ENABLED). Owner only, 404 for anyone else and
 * while the switch is off. English only, like every owner page (no member sees it).
 */
export default async function OwnerFairfaxPage() {
  if (!fairfaxUploadOn()) notFound();
  const gate = await ownerGate();
  if (!gate.ok) notFound();
  return (
    <div>
      <h1 className="font-display text-3xl font-semibold text-ink">Fairfax County permits: weekly upload</h1>
      <p className="mt-2 text-muted">
        Fairfax&apos;s permit map now needs a token, so Holler reads the county&apos;s weekly export instead. Download last week&apos;s permits
        from the{' '}
        <a href={FAIRFAX_PORTAL} className="underline" rel="noopener noreferrer" target="_blank">
          county permit portal
        </a>{' '}
        as a CSV and upload it here. Check it first (nothing is saved), then save.
      </p>
      <OwnerBidsNav current="fairfax" />
      <div className="mt-6 flex flex-col gap-3">
        <Notice tone="info">
          The rows go to the source samples only (on probation): no member sees them until the source is promoted. Needed columns:{' '}
          {FAIRFAX_REQUIRED.map((f) => FAIRFAX_HEADERS[f][0]).join(', ')}. Read when present: Record Type, Description, Status, Contractor, Zip.
          Applicant, owner and contact columns are never read.
        </Notice>
      </div>
      <FairfaxForm />
    </div>
  );
}

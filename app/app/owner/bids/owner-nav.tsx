import Link from 'next/link';
import { bidInboxEnabled } from '@/lib/signals/bid-inbox/flag';
import { fairfaxUploadOn } from '@/lib/signals/fairfax-upload-service';

/**
 * The owner pages for hand-added bids, plus the bid inbox while HOLLER_BID_INBOX_ENABLED is on (round 37) and the Fairfax permit upload while
 * HOLLER_FAIRFAX_UPLOAD_ENABLED is on (round 48). Owner only; English only (no member sees these pages).
 */
export function OwnerBidsNav({ current }: { current: 'add' | 'import' | 'checklist' | 'inbox' | 'fairfax' }) {
  const items = [
    { id: 'add', href: '/app/owner/bids', label: 'Quick add' },
    { id: 'import', href: '/app/owner/bids/import', label: 'CSV import' },
    { id: 'checklist', href: '/app/owner/bids/checklist', label: 'Weekly check list' },
    ...(bidInboxEnabled() ? ([{ id: 'inbox', href: '/app/owner/bids/inbox', label: 'Bid inbox' }] as const) : []),
    ...(fairfaxUploadOn() ? ([{ id: 'fairfax', href: '/app/owner/fairfax', label: 'Fairfax permits' }] as const) : []),
  ] as const;
  return (
    <nav aria-label="Hand-added bids" className="mt-4 flex flex-wrap gap-3 text-sm">
      {items.map((i) =>
        i.id === current ? (
          <span key={i.id} aria-current="page" className="rounded-control border border-ink px-3 py-1.5 font-semibold text-ink">
            {i.label}
          </span>
        ) : (
          <Link key={i.id} href={i.href} className="rounded-control border border-line-strong px-3 py-1.5 text-ink underline-offset-2 hover:underline">
            {i.label}
          </Link>
        ),
      )}
    </nav>
  );
}

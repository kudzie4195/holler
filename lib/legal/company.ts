/**
 * Who operates Holler, for legal pages, the site footer and email footers.
 * One place to change. The postal address is required in commercial email (CAN-SPAM).
 */
export const COMPANY = {
  brand: 'Holler',
  legalName: 'ColorLabPro, Inc.',
  entity: 'a Delaware corporation',
  addressLines: ['2535 Dallas Highway SW STE B #1036', 'Marietta, GA 30064', 'USA'],
  /** Single-line form for email footers. */
  addressLine: '2535 Dallas Highway SW STE B #1036, Marietta, GA 30064, USA',
  governingLaw: 'Delaware',
  site: 'localholler.com',
} as const;

/**
 * Holler's own social profiles, verified live before being added. Drives the footer "Follow" links and the Organization sameAs.
 * Add a profile only once its URL resolves to Holler's account; never guess a handle.
 */
export const SOCIAL: readonly { label: string; href: string }[] = [
  { label: 'Instagram', href: 'https://www.instagram.com/local_holler/' },
  { label: 'TikTok', href: 'https://www.tiktok.com/@local_holler' },
  // { label: 'Facebook', href: 'https://www.facebook.com/HANDLE' },
  // { label: 'X', href: 'https://x.com/HANDLE' },
];

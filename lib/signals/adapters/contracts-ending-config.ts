/**
 * Round 48: ids, places and endpoints of the "Work coming" contract feeds (contracts-ending.ts), with no import, so lib/signals/probation.ts
 * and lib/admin/metros.ts can read them without loading the adapter. Always on probation.
 */
export const CONTRACT_WINDOW = { minDays: 30, maxDays: 180 } as const;

export const CHICAGO_CONTRACTS_DS = {
  id: 'contracts-chicago-ending',
  city: 'Chicago',
  state: 'IL',
  center: { lat: 41.8781, lon: -87.6298 },
  endpoint: 'https://data.cityofchicago.org/resource/rsxa-ify5.json',
  pageUrl: 'https://data.cityofchicago.org/d/rsxa-ify5',
  probation: true as const,
};

export const NYC_CONTRACTS_DS = {
  id: 'contracts-nyc-ending',
  city: 'New York City',
  state: 'NY',
  center: { lat: 40.7128, lon: -74.006 },
  endpoint: 'https://www.checkbooknyc.com/api',
  pageUrl: 'https://www.checkbooknyc.com/',
  probation: true as const,
};

/** Both contract feeds (approx-location.ts words their place like a city bid's). */
export const CONTRACT_ENDING_SOURCE_IDS: readonly string[] = [CHICAGO_CONTRACTS_DS.id, NYC_CONTRACTS_DS.id];

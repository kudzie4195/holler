/**
 * Round 45: the place and id of the Arlington County, Virginia permit feed (lib/signals/adapters/odata-arlingtonva.ts), with no import, so
 * lib/signals/probation.ts and lib/admin/metros.ts can read them without loading the adapter. Not Arlington, Texas (arcgis-arlington-permits).
 */
export const ARLINGTONVA_SOURCE = 'odata-arlingtonva-permits';
export const ARLINGTONVA_ENDPOINT = 'https://datahub-v2.arlingtonva.us/api/Permit/Permit';
/** Where the source is (lib/admin/metros.ts sourcePlaces): Arlington County, Virginia, in the DC metro. Always on probation. */
export const ARLINGTONVA_PERMITS_DS = { id: ARLINGTONVA_SOURCE, city: 'Arlington County', state: 'VA', countyAnchor: { lat: 38.8816, lon: -77.1043 }, probation: true as const };

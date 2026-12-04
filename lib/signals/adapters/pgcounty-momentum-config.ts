/**
 * Round 48: place and id of the Prince George's County DPIE permit layer (lib/signals/adapters/pgcounty-momentum.ts), with no import, so
 * lib/signals/probation.ts and lib/admin/metros.ts can read them without loading the adapter.
 */
export const PG_MOMENTUM_SOURCE = 'arcgis-pgcounty-momentum-permits';
/** "Building Permit - Momentum (DPIE)", layer 0 of the county planning GIS [O: the layer's own name, seen in a search result 2026-12-04]. */
export const PG_MOMENTUM_LAYER = 'https://gisdata.pgplanning.org/arcgis/rest/services/Applications/Momentum_DPIE/MapServer/0';
/** Prince George's County seat (Upper Marlboro), the same anchor as socrata-pgcounty-permits. Always on probation. */
export const PG_MOMENTUM_DS = { id: PG_MOMENTUM_SOURCE, city: "Prince George's County", state: 'MD', countyAnchor: { lat: 38.8296, lon: -76.8466 }, probation: true as const };
/** The Socrata permit set this layer replaces (disabled since 2026-11: newest row 2026-09-25). Never both: see pgcounty-momentum.ts. */
export const PG_SOCRATA_SOURCE = 'socrata-pgcounty-permits';

import type { Adapter } from './types';
import { adapters as nws } from './adapters/nws';
import { adapters as spc } from './adapters/spc';
import { adapters as lsr } from './adapters/lsr';
import { adapters as fema } from './adapters/fema';
import { adapters as usgs } from './adapters/usgs';
import { adapters as faa } from './adapters/faa';
import { adapters as socrata } from './adapters/socrata';
import { adapters as carto } from './adapters/carto';
import { adapters as sales, r48SaleAdapters } from './adapters/sales';
import { adapters as nycHeat } from './adapters/nyc-hpd';
import { adapters as arcgis } from './adapters/arcgis';
import { adapters as arcgisJohnsCreek } from './adapters/arcgis-johnscreek';
import { adapters as arcgisCobb, COBB_SOURCE_IDS } from './adapters/arcgis-cobb';
import { adapters as usaspending } from './adapters/usaspending';
import { adapters as sam } from './adapters/sam';
import { adapters as cityBids } from './adapters/city-bids';
import { adapters as localBids } from './adapters/bids-local';
import { adapters as erate } from './adapters/erate';
import { adapters as pageWatch } from './adapters/page-watch';
import { adapters as ticketmaster } from './adapters/ticketmaster';
import { adapters as bluesky } from './adapters/bluesky';
import { adapters as websearch } from './adapters/websearch';
import { adapters as houstonPermits } from './adapters/houston-permits';
import { adapters as arlingtonVaPermits } from './adapters/odata-arlingtonva';
import { adapters as arlingtonVaMore } from './adapters/odata-arlingtonva-more';
import { adapters as pgMomentum } from './adapters/pgcounty-momentum';
import { adapters as contractsEnding } from './adapters/contracts-ending';
import { adapters as fairfaxUpload } from './adapters/upload-fairfax';

export const ALL_ADAPTERS: Adapter[] = [
  ...nws,
  ...spc,
  // Round 33: NWS local storm reports SPC does not carry (non-thunderstorm wind). Off unless HOLLER_LSR_ENABLED is on.
  ...lsr,
  ...fema,
  ...usgs,
  ...faa,
  // NYC 311 is built by nyc-hpd.ts (same scan, plus the HPD managing-agent company on heat rows), so it replaces the shared one in place.
  ...socrata.map((a) => nycHeat.find((n) => n.id === a.id) ?? a),
  // Philadelphia (Carto SQL API): every adapter here is on probation (samples only in holler_source_samples, never members).
  ...carto,
  // Round 20 SALES: recorded property sales (NYC, Cook County, Philadelphia, Miami-Dade), every one on probation.
  ...sales,
  // The Cobb permit layers are built by arcgis-cobb.ts (approximate location marker), so the shared list skips them.
  ...arcgis.filter((a) => !COBB_SOURCE_IDS.includes(a.id)),
  ...arcgisCobb,
  ...arcgisJohnsCreek,
  // Round 20 NEXT: the Houston weekly permit activity report (HTML table), on probation.
  ...houstonPermits,
  // Round 45: Arlington County, Virginia permits (OData), on probation and off unless HOLLER_ARLINGTONVA_PERMITS_ENABLED is on.
  ...arlingtonVaPermits,
  // Round 48: more launch-market feeds, every one on probation and off unless its own switch is on (lib/signals/r48-switches.ts). The NYC
  // DOB NOW and SLA feeds are Socrata entries (r48-socrata-datasets.ts) and DC sales is built by the sale adapter (sales-datasets.ts DC_SALES).
  ...arlingtonVaMore,
  ...r48SaleAdapters,
  ...pgMomentum,
  ...contractsEnding,
  ...fairfaxUpload,
  ...usaspending,
  ...sam,
  // City open bids: registered, but off unless HOLLER_BIDS_ENABLED is on (lib/signals/bid-sources.ts).
  ...cityBids,
  // Atlanta-area county and city bid pages read with Firecrawl: on only with HOLLER_BIDS_ENABLED and FIRECRAWL_API_KEY both set.
  ...localBids,
  // Round 33: USAC E-Rate Form 470 requests (schools and libraries, network cabling): on only with HOLLER_ERATE_ENABLED and HOLLER_BIDS_ENABLED both set.
  ...erate,
  // Round 20 page watch: public bid pages read with a plain fetch (Firecrawl only where a page needs a browser). All on probation.
  ...pageWatch,
  ...ticketmaster,
  ...bluesky,
  ...websearch,
];

export function getAdapter(id: string): Adapter | undefined {
  return ALL_ADAPTERS.find((a) => a.id === id);
}

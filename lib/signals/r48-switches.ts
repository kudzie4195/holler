/**
 * Round 48 launch-market feeds, second batch: one default-off switch per new source. Each is OFF unless "1", "true", "on" or "yes" (any
 * case), read at CALL time (server only, like HOLLER_ARLINGTONVA_PERMITS_ENABLED): the scan fetches a source only while its switch is on.
 * Every one of these sources is ON PROBATION whatever its switch says (rows go to holler_source_samples only, never to a member), so a switch
 * decides only whether the source is read. No switch here changes a probation set, a label or a coverage claim, so none is inlined at build.
 *
 *   HOLLER_NYC_FACADES_ENABLED            socrata-nyc-facade-filings        NYC DOB NOW facade filings (unsafe or SWARMP)
 *   HOLLER_NYC_BOILERS_ENABLED            socrata-nyc-boiler-defects        NYC DOB NOW boiler inspections with defects (volume count only)
 *   HOLLER_NYC_ELEVATORS_ENABLED          socrata-nyc-elevator-defects      NYC DOB NOW elevator filings with defects
 *   HOLLER_NYS_SLA_PENDING_ENABLED        socrata-nys-sla-pending           NY State Liquor Authority pending on-premises licences (5 boroughs)
 *   HOLLER_PG_MOMENTUM_ENABLED            arcgis-pgcounty-momentum-permits  Prince George's County DPIE permits (Momentum layer)
 *   HOLLER_ARLINGTONVA_STOPWORK_ENABLED   odata-arlingtonva-stop-work       Arlington County VA stop work orders and unsafe building notices
 *   HOLLER_ARLINGTONVA_SALES_ENABLED      odata-arlingtonva-sales           Arlington County VA property sales
 *   HOLLER_DC_SALES_ENABLED               arcgis-dc-sales                   DC property sales (ITSPE)
 *   HOLLER_CHICAGO_CONTRACTS_ENABLED      contracts-chicago-ending          Chicago city contracts ending in 30 to 180 days
 *   HOLLER_NYC_CONTRACTS_ENABLED          contracts-nyc-ending              NYC city service contracts ending in 30 to 180 days (Checkbook NYC)
 *   HOLLER_FAIRFAX_UPLOAD_ENABLED         upload-fairfax-permits            the owner's weekly Fairfax permit CSV (owner page and its source)
 *
 * No imports: config modules read these readers without loading an adapter.
 */

export const R48_FLAGS = {
  nycFacades: 'HOLLER_NYC_FACADES_ENABLED',
  nycBoilers: 'HOLLER_NYC_BOILERS_ENABLED',
  nycElevators: 'HOLLER_NYC_ELEVATORS_ENABLED',
  nysSlaPending: 'HOLLER_NYS_SLA_PENDING_ENABLED',
  pgMomentum: 'HOLLER_PG_MOMENTUM_ENABLED',
  arlingtonVaStopWork: 'HOLLER_ARLINGTONVA_STOPWORK_ENABLED',
  arlingtonVaSales: 'HOLLER_ARLINGTONVA_SALES_ENABLED',
  dcSales: 'HOLLER_DC_SALES_ENABLED',
  chicagoContracts: 'HOLLER_CHICAGO_CONTRACTS_ENABLED',
  nycContracts: 'HOLLER_NYC_CONTRACTS_ENABLED',
  fairfaxUpload: 'HOLLER_FAIRFAX_UPLOAD_ENABLED',
} as const;

export type R48Flag = (typeof R48_FLAGS)[keyof typeof R48_FLAGS];

/** Every round 48 switch name, in the order LAUNCH.md lists them. */
export const R48_FLAG_NAMES: readonly R48Flag[] = Object.values(R48_FLAGS);

const on = (v: string | undefined) => typeof v === 'string' && /^(?:1|true|on|yes)$/i.test(v.trim());

/** True while the named round 48 switch is on (read now). An unknown name is off. */
export function r48SwitchOn(name: string, env: Record<string, string | undefined> = process.env): boolean {
  return (R48_FLAG_NAMES as readonly string[]).includes(name) && on(env[name]);
}

/** A reader of one switch, for Adapter.enabled. */
export const r48Reader = (name: R48Flag) => () => r48SwitchOn(name);

/**
 * Round 40: a member's local clock for the alert emails. Holler stores no time zone per member, so the zone is read from the state of the
 * member's main area (holler_profiles.state): the zone most of that state's people live in. A member with no state, or a state not in
 * the table, gets America/New_York (the brief's fallback). Pure; Intl only, no network.
 *
 * A few states span two zones (the Florida panhandle, west Texas, the Dakotas, Kentucky and Tennessee, Indiana's corners, Oregon's east
 * edge, Idaho's north). Those members get the state's main zone: an alert batched at 7am may reach them at 6am or 8am. Said in LAUNCH.md.
 */
export const DEFAULT_MEMBER_TZ = 'America/New_York';

const STATE_TZ: Record<string, string> = {
  AL: 'America/Chicago', AK: 'America/Anchorage', AZ: 'America/Phoenix', AR: 'America/Chicago', CA: 'America/Los_Angeles',
  CO: 'America/Denver', CT: 'America/New_York', DE: 'America/New_York', DC: 'America/New_York', FL: 'America/New_York',
  GA: 'America/New_York', HI: 'Pacific/Honolulu', ID: 'America/Boise', IL: 'America/Chicago', IN: 'America/Indiana/Indianapolis',
  IA: 'America/Chicago', KS: 'America/Chicago', KY: 'America/New_York', LA: 'America/Chicago', ME: 'America/New_York',
  MD: 'America/New_York', MA: 'America/New_York', MI: 'America/Detroit', MN: 'America/Chicago', MS: 'America/Chicago',
  MO: 'America/Chicago', MT: 'America/Denver', NE: 'America/Chicago', NV: 'America/Los_Angeles', NH: 'America/New_York',
  NJ: 'America/New_York', NM: 'America/Denver', NY: 'America/New_York', NC: 'America/New_York', ND: 'America/Chicago',
  OH: 'America/New_York', OK: 'America/Chicago', OR: 'America/Los_Angeles', PA: 'America/New_York', RI: 'America/New_York',
  SC: 'America/New_York', SD: 'America/Chicago', TN: 'America/Chicago', TX: 'America/Chicago', UT: 'America/Denver',
  VT: 'America/New_York', VA: 'America/New_York', WA: 'America/Los_Angeles', WV: 'America/New_York', WI: 'America/Chicago',
  WY: 'America/Denver', PR: 'America/Puerto_Rico',
};

/** The member's time zone from the state of the main area. Unknown or empty: America/New_York. */
export function memberTimeZone(state: string | null | undefined): string {
  const key = typeof state === 'string' ? state.trim().toUpperCase() : '';
  return STATE_TZ[key] ?? DEFAULT_MEMBER_TZ;
}

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 Sunday .. 6 Saturday. */
  weekday: number;
}

/** What the clock on the wall reads at instant `ms` in `tz`. An invalid zone reads America/New_York. */
export function wallClock(ms: number, tz: string): WallClock {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(new Date(ms));
  } catch {
    return wallClock(ms, DEFAULT_MEMBER_TZ);
  }
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  return { year: n('year'), month: n('month'), day: n('day'), hour: n('hour') % 24, minute: n('minute'), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd) };
}

/**
 * The instant at which the wall clock in `tz` reads `hour`:00 on the same local day as `ms`. Two correction passes cover a DST change
 * between `ms` and that hour (the same method as lib/season/active.ts weekStartMs).
 */
export function localHourMs(ms: number, tz: string, hour: number, dayOffset = 0): number {
  const w = wallClock(ms, tz);
  const target = Date.UTC(w.year, w.month - 1, w.day + dayOffset, hour, 0, 0);
  let t = target;
  for (let i = 0; i < 3; i++) {
    const c = wallClock(t, tz);
    const asUtc = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, 0);
    t = t + (target - asUtc);
  }
  return t;
}

/** Local calendar day of `ms` in `tz`, as "YYYY-MM-DD". */
export function localDay(ms: number, tz: string): string {
  const w = wallClock(ms, tz);
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

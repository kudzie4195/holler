import { describe, expect, it } from 'vitest';
import { ALERT_SOURCES, SHARED_HOSTS, sourceById } from '@/lib/signals/bid-inbox/sources';
import { resolvePlace, servedPlace } from '@/lib/signals/manual-bids/record';

describe('alert sources (the 75 governments of the round 37 map)', () => {
  it('has 75 sources: 57 CivicPlus, 13 OpenGov, 5 own-site, each id unique', () => {
    expect(ALERT_SOURCES).toHaveLength(75);
    const by = (f: string) => ALERT_SOURCES.filter((s) => s.family === f).length;
    expect([by('civicplus'), by('opengov'), by('own-site')]).toEqual([57, 13, 5]);
    expect(new Set(ALERT_SOURCES.map((s) => s.id)).size).toBe(75);
  });

  it('names the own-site lists the owner listed (Chicago, DuPage, Boston, Orlando) and Watertown', () => {
    const own = ALERT_SOURCES.filter((s) => s.family === 'own-site').map((s) => s.id).sort();
    expect(own).toEqual(['boston-ma', 'boston-public-schools-ma', 'chicago-il', 'dupage-county-il', 'orlando-fl']);
    expect(sourceById('watertown-ma')?.pathKey).toBe('/ma-watertown');
  });

  it('every seat ZIP resolves and passes the served-area test quick add uses', () => {
    for (const s of ALERT_SOURCES) {
      const p = resolvePlace({ zip: s.seatZip });
      expect(p, `${s.id} ${s.seatZip}`).not.toBeNull();
      expect(p?.state, s.id).toBe(s.state);
      expect(servedPlace({ lat: p!.lat, lon: p!.lon, state: p!.state }), `${s.id} is not served`).toBe(true);
    }
  });

  it('no source uses a terms-banned host, and a shared host always has its path key', () => {
    for (const s of ALERT_SOURCES) {
      for (const h of [s.bidHost, s.signupHost]) {
        if (!h) continue;
        expect(h, s.id).not.toMatch(/bonfirehub|ionwave|demandstar/);
        if (SHARED_HOSTS.includes(h)) expect(s.pathKey, `${s.id} shares ${h}`).toBeTruthy();
      }
      expect(s.agency.length).toBeGreaterThan(3);
    }
  });
});

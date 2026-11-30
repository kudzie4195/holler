import { describe, expect, it } from 'vitest';
import { ALERT_SOURCES, linkTrust, SHARED_HOSTS, sourceById } from '@/lib/signals/bid-inbox/sources';
import { resolvePlace, servedPlace } from '@/lib/signals/manual-bids/record';

describe('alert sources (the 75 governments of the round 37 map and the 11 of the alert-routes update)', () => {
  it('has 86 sources: 57 CivicPlus, 13 OpenGov, 8 own-site, 4 PlanetBids, 2 City Record, 2 vendor portal, each id unique', () => {
    expect(ALERT_SOURCES).toHaveLength(86);
    const by = (f: string) => ALERT_SOURCES.filter((s) => s.family === f).length;
    expect([by('civicplus'), by('opengov'), by('own-site'), by('planetbids'), by('city-record'), by('vendor-portal')]).toEqual([57, 13, 8, 4, 2, 2]);
    expect(new Set(ALERT_SOURCES.map((s) => s.id)).size).toBe(86);
  });

  it('holds the 11 governments of alert-routes/updates.json with new_status enter, with their sign-up hosts', () => {
    const want: Record<string, string> = {
      'new-york-city-ny': 'a856-cityrecord.nyc.gov',
      'new-york-city-department-of-education-ny': 'a856-cityrecord.nyc.gov',
      'austin-tx': 'austintexas.gov',
      'alameda-county-ca': 'acgov.org',
      'durham-nc': 'durhamnc.gov',
      'dallas-county-tx': 'dallascounty.org',
      'southwest-ohio-regional-transit-authority-metro-oh': 'publicpurchase.com',
      'burbank-ca': 'vendors.planetbids.com',
      'culver-city-ca': 'vendors.planetbids.com',
      'sanford-fl': 'vendors.planetbids.com',
      'desoto-tx': 'vendors.planetbids.com',
    };
    for (const [id, host] of Object.entries(want)) expect(sourceById(id)?.signupHost, id).toBe(host);
    expect(sourceById('burbank-ca')?.pathKey).toBe('/portal/14210');
    expect(sourceById('southwest-ohio-regional-transit-authority-metro-oh')?.pathKey).toBe('/gems/sorta,oh');
  });

  it('linkTrust: a government\'s own host or its own platform path is trusted, anything else is not', () => {
    const marietta = sourceById('marietta-ga')!;
    expect(linkTrust(marietta, 'https://www.mariettaga.gov/Bids.aspx?bidID=412')).toBe('own');
    expect(linkTrust(marietta, 'https://bids.mariettaga.gov/x')).toBe('own');
    expect(linkTrust(marietta, 'https://marietta-bids.example-evil.com/Bids.aspx?bidID=412')).toBe('other');
    expect(linkTrust(marietta, 'https://mariettaga.gov.example-evil.com/x')).toBe('other');
    expect(linkTrust(marietta, 'https://evilmariettaga.gov/x')).toBe('other');
    expect(linkTrust(marietta, 'javascript:alert(1)')).toBe('other');
    const apopka = sourceById('apopka-fl')!;
    expect(linkTrust(apopka, 'https://procurement.opengov.com/portal/apopka/projects/9')).toBe('platform');
    expect(linkTrust(apopka, 'https://procurement.opengov.com/portal/someone-else/projects/9')).toBe('other');
    const burbank = sourceById('burbank-ca')!;
    expect(linkTrust(burbank, 'https://vendors.planetbids.com/portal/14210/bo/bo-detail/123')).toBe('platform');
    expect(linkTrust(burbank, 'https://vendors.planetbids.com/portal/39483/bo/bo-detail/123')).toBe('other');
  });

  it('names the own-site lists the owner listed (Chicago, DuPage, Boston, Orlando) and Watertown', () => {
    const own = ALERT_SOURCES.filter((s) => s.family === 'own-site').map((s) => s.id).sort();
    expect(own).toEqual(['alameda-county-ca', 'austin-tx', 'boston-ma', 'boston-public-schools-ma', 'chicago-il', 'dupage-county-il', 'durham-nc', 'orlando-fl']);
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

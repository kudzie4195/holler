import { describe, expect, it } from 'vitest';
import { ALERT_SOURCES, linkTrust, PENDING_SOURCES, SHARED_HOSTS, sourceById } from '@/lib/signals/bid-inbox/sources';
import { resolvePlace, servedPlace } from '@/lib/signals/manual-bids/record';

describe('alert sources (the 75 governments of the round 37 map and the 11 of the alert-routes update)', () => {
  it('has 92 sources: 57 CivicPlus, 13 OpenGov, 12 own-site, 4 PlanetBids, 3 City Record, 3 vendor portal, each id unique', () => {
    expect(ALERT_SOURCES).toHaveLength(92);
    const by = (f: string) => ALERT_SOURCES.filter((s) => s.family === f).length;
    expect([by('civicplus'), by('opengov'), by('own-site'), by('planetbids'), by('city-record'), by('vendor-portal')]).toEqual([57, 13, 12, 4, 3, 3]);
    expect(new Set(ALERT_SOURCES.map((s) => s.id)).size).toBe(92);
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
    expect(own).toEqual([
      'alameda-county-ca', 'arlington-county-va', 'austin-tx', 'boston-ma', 'boston-public-schools-ma', 'chicago-il', 'chicago-public-schools-il',
      'district-of-columbia-dc', 'dupage-county-il', 'durham-nc', 'montgomery-county-md', 'orlando-fl',
    ]);
    expect(sourceById('watertown-ma')?.pathKey).toBe('/ma-watertown');
  });

  it('holds the 6 live governments of the 4-metro round (DC 4, Chicago 1, New York 1), with their sign-up hosts', () => {
    const want: Record<string, string | null> = {
      'district-of-columbia-dc': 'upstream.dc.gov',
      'montgomery-county-md': 'montgomerycountymd.gov',
      'fairfax-county-va': null,
      'arlington-county-va': 'fa-exkk-saasfaprod1.fa.ocs.oraclecloud.com',
      'chicago-public-schools-il': 'cps.edu',
      'new-york-city-housing-authority-ny': 'a856-cityrecord.nyc.gov',
    };
    for (const [id, host] of Object.entries(want)) expect(sourceById(id)?.signupHost, id).toBe(host);
    expect(linkTrust(sourceById('fairfax-county-va')!, 'https://www.fairfaxcounty.gov/procurement/solicitation/x')).toBe('own');
    expect(linkTrust(sourceById('fairfax-county-va')!, 'https://mvendor.cgieva.com/Vendor/public/IVDetails.jsp')).toBe('other');
  });

  it('keeps the 6 Philadelphia-metro governments pending until their seat ZIPs pass the served-area test', () => {
    expect(PENDING_SOURCES.map((s) => s.id)).toEqual([
      'philadelphia-pa', 'septa-pa', 'school-district-of-philadelphia-pa', 'camden-nj', 'montgomery-county-pa', 'bucks-county-pa',
    ]);
    const all = [...ALERT_SOURCES, ...PENDING_SOURCES];
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    for (const s of PENDING_SOURCES) {
      expect(sourceById(s.id), `${s.id} is pending, not live`).toBeNull();
      const p = resolvePlace({ zip: s.seatZip });
      expect(p?.state, s.id).toBe(s.state);
      // Tripwire: the day Philadelphia counts as served, this fails. Move the rows into ALERT_SOURCES then.
      expect(servedPlace({ lat: p!.lat, lon: p!.lon, state: p!.state }), `${s.id} is served now: move it into ALERT_SOURCES`).toBe(false);
      for (const h of [s.bidHost, s.signupHost]) {
        if (!h) continue;
        expect(h, s.id).not.toMatch(/bonfirehub|ionwave|demandstar|bidnet/);
        if (SHARED_HOSTS.includes(h)) expect(s.pathKey, `${s.id} shares ${h}`).toBeTruthy();
      }
    }
    const montco = PENDING_SOURCES.find((s) => s.id === 'montgomery-county-pa')!;
    expect(linkTrust(montco, 'https://www.publicpurchase.com/gems/montgomerycounty,pa/buyer/public/home')).toBe('platform');
    expect(linkTrust(montco, 'https://www.publicpurchase.com/gems/sorta,oh/buyer/public/home')).toBe('other');
    const camden = PENDING_SOURCES.find((s) => s.id === 'camden-nj')!;
    expect(linkTrust(camden, 'https://camden.bidsandtenders.net/Module/Tenders/en')).toBe('own');
    expect(linkTrust(camden, 'https://trenton.bidsandtenders.net/Module/Tenders/en')).toBe('other');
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
        expect(h, s.id).not.toMatch(/bonfirehub|ionwave|demandstar|bidnet/);
        if (SHARED_HOSTS.includes(h)) expect(s.pathKey, `${s.id} shares ${h}`).toBeTruthy();
      }
      expect(s.agency.length).toBeGreaterThan(3);
    }
  });
});

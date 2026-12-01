/**
 * Round 37: the alert sources the owner signs the bid inbox up to (one row per government). SOURCE DATA, built from
 * /home/claude/gates/r37/bid-alerts/rows.json (round 37 bid-alert map): the rows with status "enter" and a sign-up address (75 of 383),
 * plus the 11 governments of /home/claude/gates/r37/alert-routes/updates.json with new_status "enter" (86 in all; their routes were found
 * from search titles and none was opened: New York City and its Department of Education on the City Record, Austin, Alameda County,
 * Durham, Dallas County, SORTA, and Burbank, Culver City, Sanford and DeSoto on PlanetBids).
 *
 * What each field is, and how far it can be trusted:
 *  - government, state, seatZip: from the map. The seat ZIP was checked against the served-area test (lib/check/coverage.ts) when the map was
 *    made, and tests/bid-inbox/sources.test.ts checks it again. A bid from this source is placed at that ZIP's centre (block level).
 *  - family: how the government sends alerts ("civicplus" Notify Me "Bid Postings", "opengov" procurement Follow, "own-site" its own list,
 *    "planetbids" vendor notifications, "city-record" the NYC City Record, "vendor-portal" a vendor account on a platform the government
 *    does not run itself: BidSync, Public Purchase, bids&tenders, Virginia's eVA). A government's own vendor-registration system (PHLContracts,
 *    DC eSourcing, an Oracle supplier portal) is "own-site".
 *    Taken from the map's alert_route. Watertown is listed by the map as CivicPlus (its list is on notifications.civicplus.com); the owner
 *    calls it an own-site list. The parser is chosen from the e-mail's own content first, this label second, so either way it is read.
 *  - signupHost, bidHost: the host of the sign-up page and of the bid page (www removed). Hosts that many governments share
 *    (procurement.opengov.com, notifications.civicplus.com) are matched with pathKey as well, never on the host alone.
 *  - agency: the buyer name written on the draft ("City of Marietta"), built from the government and its type.
 * UNVERIFIED: the map found these sign-up routes from search titles and URL patterns; it never opened a bid page, never subscribed, and
 * never saw one real alert e-mail. Which address each system sends FROM is therefore not known. Matching uses the links inside the mail
 * first (they name the government's own host), then the sender domain, then the government's name in the subject.
 */

export type AlertFamily = 'civicplus' | 'opengov' | 'own-site' | 'planetbids' | 'city-record' | 'vendor-portal';

export interface AlertSource {
  id: string;
  government: string;
  state: string;
  seatZip: string;
  family: AlertFamily;
  agency: string;
  signupHost: string | null;
  bidHost: string | null;
  /** A path prefix that tells governments apart on a shared host ("/portal/orlando"), lower-case; null when the host alone does. */
  pathKey: string | null;
}

export const ALERT_SOURCES: readonly AlertSource[] = [
  { id: "dekalb-county-ga", government: "DeKalb County", state: "GA", seatZip: "30030", family: "opengov", agency: "DeKalb County", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/dekalbcountyga" },
  { id: "paulding-county-ga", government: "Paulding County", state: "GA", seatZip: "30132", family: "civicplus", agency: "Paulding County", signupHost: "paulding.gov", bidHost: "paulding.gov", pathKey: null },
  { id: "douglas-county-ga", government: "Douglas County", state: "GA", seatZip: "30134", family: "civicplus", agency: "Douglas County", signupHost: "douglascountyga.gov", bidHost: "douglascountyga.gov", pathKey: null },
  { id: "marietta-ga", government: "Marietta", state: "GA", seatZip: "30060", family: "civicplus", agency: "City of Marietta", signupHost: "mariettaga.gov", bidHost: "mariettaga.gov", pathKey: null },
  { id: "stonecrest-ga", government: "Stonecrest", state: "GA", seatZip: "30038", family: "civicplus", agency: "City of Stonecrest", signupHost: "stonecrestga.gov", bidHost: "stonecrestga.gov", pathKey: null },
  { id: "brookhaven-ga", government: "Brookhaven", state: "GA", seatZip: "30319", family: "civicplus", agency: "City of Brookhaven", signupHost: "brookhavenga.gov", bidHost: "brookhavenga.gov", pathKey: null },
  { id: "peachtree-corners-ga", government: "Peachtree Corners", state: "GA", seatZip: "30092", family: "civicplus", agency: "City of Peachtree Corners", signupHost: "peachtreecornersga.gov", bidHost: "peachtreecornersga.gov", pathKey: null },
  { id: "fairburn-ga", government: "Fairburn", state: "GA", seatZip: "30213", family: "civicplus", agency: "City of Fairburn", signupHost: "fairburn.com", bidHost: "fairburn.com", pathKey: null },
  { id: "norcross-ga", government: "Norcross", state: "GA", seatZip: "30071", family: "civicplus", agency: "City of Norcross", signupHost: "norcrossga.net", bidHost: "norcrossga.net", pathKey: null },
  { id: "lilburn-ga", government: "Lilburn", state: "GA", seatZip: "30047", family: "civicplus", agency: "City of Lilburn", signupHost: "cityoflilburn.com", bidHost: "cityoflilburn.com", pathKey: null },
  { id: "kyle-tx", government: "Kyle", state: "TX", seatZip: "78640", family: "opengov", agency: "City of Kyle", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/cityofkyle" },
  { id: "buda-tx", government: "Buda", state: "TX", seatZip: "78610", family: "civicplus", agency: "City of Buda", signupHost: "budatx.gov", bidHost: "budatx.gov", pathKey: null },
  { id: "manor-tx", government: "Manor", state: "TX", seatZip: "78653", family: "civicplus", agency: "City of Manor", signupHost: "manortx.gov", bidHost: "manortx.gov", pathKey: null },
  { id: "gaston-county-nc", government: "Gaston County", state: "NC", seatZip: "28052", family: "civicplus", agency: "Gaston County", signupHost: "gastongov.com", bidHost: "gastongov.com", pathKey: null },
  { id: "huntersville-nc", government: "Huntersville", state: "NC", seatZip: "28078", family: "civicplus", agency: "City of Huntersville", signupHost: "huntersville.org", bidHost: "huntersville.org", pathKey: null },
  { id: "mooresville-nc", government: "Mooresville", state: "NC", seatZip: "28115", family: "opengov", agency: "City of Mooresville", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/mooresvillenc" },
  { id: "apex-nc", government: "Apex", state: "NC", seatZip: "27502", family: "civicplus", agency: "City of Apex", signupHost: "apexnc.org", bidHost: "apexnc.org", pathKey: null },
  { id: "holly-springs-nc", government: "Holly Springs", state: "NC", seatZip: "27540", family: "civicplus", agency: "City of Holly Springs", signupHost: "hollyspringsnc.gov", bidHost: "hollyspringsnc.gov", pathKey: null },
  { id: "fuquay-varina-nc", government: "Fuquay-Varina", state: "NC", seatZip: "27526", family: "civicplus", agency: "City of Fuquay-Varina", signupHost: "fuquay-varina.org", bidHost: "fuquay-varina.org", pathKey: null },
  { id: "clayton-nc", government: "Clayton", state: "NC", seatZip: "27520", family: "civicplus", agency: "City of Clayton", signupHost: "claytonnc.gov", bidHost: "claytonnc.gov", pathKey: null },
  { id: "kenner-la", government: "Kenner", state: "LA", seatZip: "70062", family: "civicplus", agency: "City of Kenner", signupHost: "kenner.la.us", bidHost: "kenner.la.us", pathKey: null },
  { id: "st-bernard-parish-la", government: "St. Bernard Parish", state: "LA", seatZip: "70043", family: "civicplus", agency: "St. Bernard Parish", signupHost: "sbpg.net", bidHost: "sbpg.net", pathKey: null },
  { id: "plaquemines-parish-la", government: "Plaquemines Parish", state: "LA", seatZip: "70037", family: "civicplus", agency: "Plaquemines Parish", signupHost: "plaqueminesparish.gov", bidHost: "plaqueminesparish.gov", pathKey: null },
  { id: "west-baton-rouge-parish-la", government: "West Baton Rouge Parish", state: "LA", seatZip: "70767", family: "civicplus", agency: "West Baton Rouge Parish", signupHost: "wbrcouncil.org", bidHost: "wbrcouncil.org", pathKey: null },
  { id: "chicago-il", government: "Chicago", state: "IL", seatZip: "60602", family: "own-site", agency: "City of Chicago", signupHost: "chicago.gov", bidHost: "chicago.gov", pathKey: null },
  { id: "dupage-county-il", government: "DuPage County", state: "IL", seatZip: "60187", family: "own-site", agency: "DuPage County", signupHost: "dupagecounty.gov", bidHost: null, pathKey: null },
  { id: "skokie-il", government: "Skokie", state: "IL", seatZip: "60077", family: "civicplus", agency: "Village of Skokie", signupHost: "skokie.gov", bidHost: "skokie.gov", pathKey: null },
  { id: "nassau-county-ny", government: "Nassau County", state: "NY", seatZip: "11501", family: "civicplus", agency: "Nassau County", signupHost: "nassaucountyny.gov", bidHost: "nassaucountyny.gov", pathKey: null },
  { id: "hempstead-town-ny", government: "Hempstead (Town)", state: "NY", seatZip: "11550", family: "civicplus", agency: "Town of Hempstead", signupHost: "hempsteadny.gov", bidHost: "hempsteadny.gov", pathKey: null },
  { id: "newark-nj", government: "Newark", state: "NJ", seatZip: "07102", family: "civicplus", agency: "City of Newark", signupHost: "newarknj.gov", bidHost: "newarknj.gov", pathKey: null },
  { id: "clifton-nj", government: "Clifton", state: "NJ", seatZip: "07013", family: "civicplus", agency: "City of Clifton", signupHost: "cliftonnj.org", bidHost: "cliftonnj.org", pathKey: null },
  { id: "new-rochelle-ny", government: "New Rochelle", state: "NY", seatZip: "10801", family: "civicplus", agency: "City of New Rochelle", signupHost: "newrochelleny.gov", bidHost: "newrochelleny.gov", pathKey: null },
  { id: "mount-vernon-ny", government: "Mount Vernon", state: "NY", seatZip: "10550", family: "opengov", agency: "City of Mount Vernon", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/mountvernonny" },
  { id: "san-mateo-county-ca", government: "San Mateo County", state: "CA", seatZip: "94063", family: "opengov", agency: "San Mateo County", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/smcgov" },
  { id: "seattle-wa", government: "Seattle", state: "WA", seatZip: "98104", family: "opengov", agency: "City of Seattle", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/seattle" },
  { id: "redmond-wa", government: "Redmond", state: "WA", seatZip: "98052", family: "civicplus", agency: "City of Redmond", signupHost: "redmond.gov", bidHost: "redmond.gov", pathKey: null },
  { id: "bothell-wa", government: "Bothell", state: "WA", seatZip: "98011", family: "civicplus", agency: "City of Bothell", signupHost: "bothellwa.gov", bidHost: "bothellwa.gov", pathKey: null },
  { id: "el-monte-ca", government: "El Monte", state: "CA", seatZip: "91731", family: "civicplus", agency: "City of El Monte", signupHost: "elmonteca.gov", bidHost: "elmonteca.gov", pathKey: null },
  { id: "west-covina-ca", government: "West Covina", state: "CA", seatZip: "91790", family: "civicplus", agency: "City of West Covina", signupHost: "westcovina.gov", bidHost: "westcovina.gov", pathKey: null },
  { id: "alhambra-ca", government: "Alhambra", state: "CA", seatZip: "91801", family: "civicplus", agency: "City of Alhambra", signupHost: "alhambraca.gov", bidHost: "alhambraca.gov", pathKey: null },
  { id: "garland-tx", government: "Garland", state: "TX", seatZip: "75040", family: "civicplus", agency: "City of Garland", signupHost: "garlandtx.gov", bidHost: "garlandtx.gov", pathKey: null },
  { id: "cedar-hill-tx", government: "Cedar Hill", state: "TX", seatZip: "75104", family: "civicplus", agency: "City of Cedar Hill", signupHost: "ci.cedarhill.tx.us", bidHost: "ci.cedarhill.tx.us", pathKey: null },
  { id: "duncanville-tx", government: "Duncanville", state: "TX", seatZip: "75116", family: "civicplus", agency: "City of Duncanville", signupHost: "duncanvilletx.gov", bidHost: "duncanvilletx.gov", pathKey: null },
  { id: "kenton-county-ky", government: "Kenton County", state: "KY", seatZip: "41011", family: "opengov", agency: "Kenton County", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/kentoncounty" },
  { id: "boone-county-ky", government: "Boone County", state: "KY", seatZip: "41005", family: "opengov", agency: "Boone County", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/boonecountyky" },
  { id: "newport-ky", government: "Newport", state: "KY", seatZip: "41071", family: "civicplus", agency: "City of Newport", signupHost: "newportky.gov", bidHost: "newportky.gov", pathKey: null },
  { id: "loveland-oh", government: "Loveland", state: "OH", seatZip: "45140", family: "civicplus", agency: "City of Loveland", signupHost: "lovelandoh.gov", bidHost: "lovelandoh.gov", pathKey: null },
  { id: "boston-ma", government: "Boston", state: "MA", seatZip: "02201", family: "own-site", agency: "City of Boston", signupHost: "boston.gov", bidHost: "boston.gov", pathKey: null },
  { id: "boston-public-schools-ma", government: "Boston Public Schools", state: "MA", seatZip: "02119", family: "own-site", agency: "Boston Public Schools", signupHost: "boston.gov", bidHost: "boston.gov", pathKey: null },
  { id: "malden-ma", government: "Malden", state: "MA", seatZip: "02148", family: "civicplus", agency: "City of Malden", signupHost: "cityofmalden.org", bidHost: "cityofmalden.org", pathKey: null },
  { id: "waltham-ma", government: "Waltham", state: "MA", seatZip: "02453", family: "civicplus", agency: "City of Waltham", signupHost: "city.waltham.ma.us", bidHost: "city.waltham.ma.us", pathKey: null },
  { id: "braintree-ma", government: "Braintree", state: "MA", seatZip: "02184", family: "civicplus", agency: "Town of Braintree", signupHost: "braintreema.gov", bidHost: "braintreema.gov", pathKey: null },
  { id: "watertown-ma", government: "Watertown", state: "MA", seatZip: "02472", family: "civicplus", agency: "Town of Watertown", signupHost: "notifications.civicplus.com", bidHost: null, pathKey: "/ma-watertown" },
  { id: "chesapeake-va", government: "Chesapeake", state: "VA", seatZip: "23322", family: "civicplus", agency: "City of Chesapeake", signupHost: "cityofchesapeake.net", bidHost: "cityofchesapeake.net", pathKey: null },
  { id: "norfolk-va", government: "Norfolk", state: "VA", seatZip: "23510", family: "opengov", agency: "City of Norfolk", signupHost: "norfolk.gov", bidHost: "norfolk.gov", pathKey: null },
  { id: "newport-news-va", government: "Newport News", state: "VA", seatZip: "23607", family: "civicplus", agency: "City of Newport News", signupHost: "nnva.gov", bidHost: "nnva.gov", pathKey: null },
  { id: "suffolk-va", government: "Suffolk", state: "VA", seatZip: "23434", family: "civicplus", agency: "City of Suffolk", signupHost: "suffolkva.us", bidHost: "suffolkva.us", pathKey: null },
  { id: "poquoson-va", government: "Poquoson", state: "VA", seatZip: "23662", family: "civicplus", agency: "City of Poquoson", signupHost: "poquoson-va.gov", bidHost: "poquoson-va.gov", pathKey: null },
  { id: "buffalo-ny", government: "Buffalo", state: "NY", seatZip: "14202", family: "civicplus", agency: "City of Buffalo", signupHost: "ny-buffalo.civicplus.com", bidHost: "ny-buffalo.civicplus.com", pathKey: null },
  { id: "loudoun-county-va", government: "Loudoun County", state: "VA", seatZip: "20175", family: "civicplus", agency: "Loudoun County", signupHost: "loudoun.gov", bidHost: "loudoun.gov", pathKey: null },
  { id: "bowie-md", government: "Bowie", state: "MD", seatZip: "20715", family: "civicplus", agency: "City of Bowie", signupHost: "cityofbowie.org", bidHost: "cityofbowie.org", pathKey: null },
  { id: "college-park-md", government: "College Park", state: "MD", seatZip: "20740", family: "civicplus", agency: "City of College Park", signupHost: "collegeparkmd.gov", bidHost: "collegeparkmd.gov", pathKey: null },
  { id: "laurel-md", government: "Laurel", state: "MD", seatZip: "20707", family: "civicplus", agency: "City of Laurel", signupHost: "cityoflaurel.org", bidHost: "cityoflaurel.org", pathKey: null },
  { id: "takoma-park-md", government: "Takoma Park", state: "MD", seatZip: "20912", family: "civicplus", agency: "City of Takoma Park", signupHost: "takomaparkmd.gov", bidHost: "takomaparkmd.gov", pathKey: null },
  { id: "orange-county-fl", government: "Orange County", state: "FL", seatZip: "32801", family: "opengov", agency: "Orange County", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/orangecountyfl" },
  { id: "orlando-fl", government: "Orlando", state: "FL", seatZip: "32801", family: "own-site", agency: "City of Orlando", signupHost: "orlando.gov", bidHost: "procurement.opengov.com", pathKey: "/portal/orlando" },
  { id: "st-cloud-fl", government: "St. Cloud", state: "FL", seatZip: "34769", family: "civicplus", agency: "City of St. Cloud", signupHost: "stcloudfl.gov", bidHost: "stcloudfl.gov", pathKey: null },
  { id: "apopka-fl", government: "Apopka", state: "FL", seatZip: "32703", family: "opengov", agency: "City of Apopka", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/apopka" },
  { id: "ocoee-fl", government: "Ocoee", state: "FL", seatZip: "34761", family: "opengov", agency: "City of Ocoee", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/ocoeefl" },
  { id: "oviedo-fl", government: "Oviedo", state: "FL", seatZip: "32765", family: "civicplus", agency: "City of Oviedo", signupHost: "cityofoviedo.net", bidHost: "cityofoviedo.net", pathKey: null },
  { id: "winter-park-fl", government: "Winter Park", state: "FL", seatZip: "32789", family: "opengov", agency: "City of Winter Park", signupHost: "procurement.opengov.com", bidHost: "procurement.opengov.com", pathKey: "/portal/cityofwinterpark" },
  { id: "casselberry-fl", government: "Casselberry", state: "FL", seatZip: "32707", family: "civicplus", agency: "City of Casselberry", signupHost: "casselberry.org", bidHost: "casselberry.org", pathKey: null },
  { id: "clay-county-mo", government: "Clay County", state: "MO", seatZip: "64068", family: "civicplus", agency: "Clay County", signupHost: "claycountymo.gov", bidHost: "claycountymo.gov", pathKey: null },
  { id: "shawnee-ks", government: "Shawnee", state: "KS", seatZip: "66203", family: "civicplus", agency: "City of Shawnee", signupHost: "cityofshawnee.org", bidHost: "cityofshawnee.org", pathKey: null },
  { id: "liberty-mo", government: "Liberty", state: "MO", seatZip: "64068", family: "civicplus", agency: "City of Liberty", signupHost: "libertymissouri.gov", bidHost: "libertymissouri.gov", pathKey: null },
  { id: "new-york-city-ny", government: "New York City", state: "NY", seatZip: "10007", family: "city-record", agency: "City of New York", signupHost: "a856-cityrecord.nyc.gov", bidHost: "a856-cityrecord.nyc.gov", pathKey: null },
  { id: "new-york-city-department-of-education-ny", government: "New York City Department of Education", state: "NY", seatZip: "10007", family: "city-record", agency: "New York City Department of Education", signupHost: "a856-cityrecord.nyc.gov", bidHost: "a856-cityrecord.nyc.gov", pathKey: null },
  { id: "austin-tx", government: "Austin", state: "TX", seatZip: "78701", family: "own-site", agency: "City of Austin", signupHost: "austintexas.gov", bidHost: "financeonline.austintexas.gov", pathKey: null },
  { id: "alameda-county-ca", government: "Alameda County", state: "CA", seatZip: "94612", family: "own-site", agency: "Alameda County", signupHost: "acgov.org", bidHost: "acgov.org", pathKey: null },
  { id: "durham-nc", government: "Durham", state: "NC", seatZip: "27701", family: "own-site", agency: "City of Durham", signupHost: "durhamnc.gov", bidHost: null, pathKey: null },
  { id: "dallas-county-tx", government: "Dallas County", state: "TX", seatZip: "75202", family: "vendor-portal", agency: "Dallas County", signupHost: "dallascounty.org", bidHost: "dallascounty.org", pathKey: null },
  { id: "southwest-ohio-regional-transit-authority-metro-oh", government: "Southwest Ohio Regional Transit Authority (Metro)", state: "OH", seatZip: "45202", family: "vendor-portal", agency: "Southwest Ohio Regional Transit Authority", signupHost: "publicpurchase.com", bidHost: "publicpurchase.com", pathKey: "/gems/sorta,oh" },
  { id: "burbank-ca", government: "Burbank", state: "CA", seatZip: "91502", family: "planetbids", agency: "City of Burbank", signupHost: "vendors.planetbids.com", bidHost: "vendors.planetbids.com", pathKey: "/portal/14210" },
  { id: "culver-city-ca", government: "Culver City", state: "CA", seatZip: "90232", family: "planetbids", agency: "City of Culver City", signupHost: "vendors.planetbids.com", bidHost: "vendors.planetbids.com", pathKey: "/portal/39483" },
  { id: "sanford-fl", government: "Sanford", state: "FL", seatZip: "32771", family: "planetbids", agency: "City of Sanford", signupHost: "vendors.planetbids.com", bidHost: "vendors.planetbids.com", pathKey: "/portal/89465" },
  { id: "desoto-tx", government: "DeSoto", state: "TX", seatZip: "75115", family: "planetbids", agency: "City of DeSoto", signupHost: "vendors.planetbids.com", bidHost: "vendors.planetbids.com", pathKey: "/portal/78951" },

  // Round 4-metros (2026-12-01): the biggest bid issuers of the Washington DC, Chicago and New York metros that have an e-mail route
  // (the Philadelphia ones wait in PENDING_SOURCES below). Each route was read on the government's own page (WebFetch), not only from a
  // search title; none was subscribed to, so the sender address is still unknown (see UNVERIFIED in the header). The governments left
  // out, and why, are listed in handover/bid-signup-checklist-4-metros.md.
  // Washington DC metro.
  // OCP eSourcing (free): "To receive electronic notifications, your company must be registered with OCP's electronic solicitations
  // system, eSourcing." Needs a tax ID; OCP says eSourcing does not support Chrome, Apple OS or Linux.
  { id: "district-of-columbia-dc", government: "District of Columbia", state: "DC", seatZip: "20004", family: "own-site", agency: "DC Office of Contracting and Procurement", signupHost: "upstream.dc.gov", bidHost: "ocp.dc.gov", pathKey: null },
  // Central Vendor Registration System (free): registering "will allow the County to notify your firm when procurement opportunities
  // become available", by the goods and services picked.
  { id: "montgomery-county-md", government: "Montgomery County", state: "MD", seatZip: "20850", family: "own-site", agency: "Montgomery County", signupHost: "montgomerycountymd.gov", bidHost: "montgomerycountymd.gov", pathKey: null },
  // eVA, Virginia's state portal (free to join): "eVA emails a 'Notice of Solicitation' (NOS) to vendors who have registered with
  // matching commodity codes." eVA's hosts serve every Virginia agency with no per-agency path, so they are NOT stored: an eVA notice is
  // tied to Fairfax only by a link to fairfaxcounty.gov, otherwise it waits for the owner's check.
  { id: "fairfax-county-va", government: "Fairfax County", state: "VA", seatZip: "22030", family: "vendor-portal", agency: "Fairfax County", signupHost: null, bidHost: "fairfaxcounty.gov", pathKey: null },
  // PRISM+ (Oracle): new suppliers "select the products and services for which you would like to receive future solicitation
  // notifications". UNVERIFIED: the page does not say the notification is an e-mail, nor whether registration is free; the sign-up host
  // is Arlington's own Oracle tenant, read from the county's registration guide.
  { id: "arlington-county-va", government: "Arlington County", state: "VA", seatZip: "22201", family: "own-site", agency: "Arlington County", signupHost: "fa-exkk-saasfaprod1.fa.ocs.oraclecloud.com", bidHost: "arlingtonva.us", pathKey: null },
  // Chicago metro.
  // CPS's own list: "Sign up for notification of future contract opportunities" (a Constant Contact form; that host is shared by every
  // Constant Contact customer, so it is not stored). The bids themselves are on a Bonfire portal, which is never stored either.
  { id: "chicago-public-schools-il", government: "Chicago Public Schools", state: "IL", seatZip: "60602", family: "own-site", agency: "Chicago Public Schools", signupHost: "cps.edu", bidHost: "cps.edu", pathKey: null },
  // New York metro.
  // NYCHA: "To see notices of NYCHA bid opportunities, vendors are encouraged to register with the City Record."
  { id: "new-york-city-housing-authority-ny", government: "New York City Housing Authority", state: "NY", seatZip: "10007", family: "city-record", agency: "New York City Housing Authority", signupHost: "a856-cityrecord.nyc.gov", bidHost: "a856-cityrecord.nyc.gov", pathKey: null },
];

/**
 * Round 4-metros: the Philadelphia-metro governments with an e-mail route, NOT yet live. Their seat ZIPs fail the served-area test today
 * (lib/check/coverage.ts counts only Socrata and ArcGIS feeds, and Philadelphia's live feeds are Carto ones), so a bid placed there would
 * be refused as "outside_area". tests/bid-inbox/sources.test.ts fails the day these ZIPs pass: move the rows into ALERT_SOURCES then.
 * Kudzi can sign up to these now; until then their alerts land unmatched and wait for his check.
 */
export const PENDING_SOURCES: readonly AlertSource[] = [
  // Philadelphia metro.
  // PHLContracts: a registered vendor picks NIGP codes; "Initial notification of bidding opportunities are sent to the email address
  // provided on the General tab" (PHLContracts vendor guide). Needs a vendor registration (tax ID).
  { id: "philadelphia-pa", government: "Philadelphia", state: "PA", seatZip: "19107", family: "own-site", agency: "City of Philadelphia", signupHost: "phlcontracts.phila.gov", bidHost: "phila.gov", pathKey: null },
  // SEPTA eProcurement System: "Once registered, vendors will receive automatic notification of contracting opportunities."
  { id: "septa-pa", government: "Southeastern Pennsylvania Transportation Authority", state: "PA", seatZip: "19107", family: "own-site", agency: "SEPTA", signupHost: "epsadmin.septa.org", bidHost: "septa.org", pathKey: null },
  // Oracle Supplier Portal: an address with the "RFQ or Bidding" purpose receives "notifications of posted RFPs, RFQs, and bids".
  { id: "school-district-of-philadelphia-pa", government: "School District of Philadelphia", state: "PA", seatZip: "19130", family: "own-site", agency: "School District of Philadelphia", signupHost: "philasd.org", bidHost: "philasd.org", pathKey: null },
  // bids&tenders (free): "Registered suppliers will receive notifications when an opportunity is posted." The host is Camden's own
  // subdomain of bidsandtenders.net, so it names Camden on its own.
  { id: "camden-nj", government: "Camden", state: "NJ", seatZip: "08102", family: "vendor-portal", agency: "City of Camden", signupHost: "camden.bidsandtenders.net", bidHost: "camden.bidsandtenders.net", pathKey: null },
  // Public Purchase (free): "daily email notifications of targeted bids" for the agencies a vendor registers with.
  { id: "montgomery-county-pa", government: "Montgomery County", state: "PA", seatZip: "19401", family: "vendor-portal", agency: "Montgomery County", signupHost: "publicpurchase.com", bidHost: "publicpurchase.com", pathKey: "/gems/montgomerycounty,pa" },
  // CivicPlus "Sign up to receive a text message or email when new bids are added!" (list.aspx?Mode=Subscribe#bids).
  { id: "bucks-county-pa", government: "Bucks County", state: "PA", seatZip: "18901", family: "civicplus", agency: "Bucks County", signupHost: "buckscounty.gov", bidHost: "buckscounty.gov", pathKey: null },
];

/**
 * Hosts many governments share (a vendor platform): a link or sender on one of these names a government only together with its pathKey.
 * "vendors.planetbids.com" and "publicpurchase.com" are the hosts stored in the rows above; the shorter names cover their subdomains.
 */
export const SHARED_HOSTS: readonly string[] = [
  'procurement.opengov.com',
  'opengov.com',
  'notifications.civicplus.com',
  'civicplus.com',
  'vendors.planetbids.com',
  'planetbids.com',
  'publicpurchase.com',
  'bidsync.com',
  'periscopeholdings.com',
  'govdelivery.com',
];

export type LinkTrust = 'own' | 'platform' | 'other';

/**
 * Whose page a link is, for one government: "own" when it is on the government's own bid or sign-up host, "platform" when it is on the
 * vendor platform the government uses AND under that government's own path (procurement.opengov.com/portal/orlando, a PlanetBids
 * /portal/14210), "other" for anything else. A draft is "ready" only for "own" or "platform": an e-mail can say anything, and a link to some
 * other host in a government's name is exactly what a forged alert looks like.
 */
export function linkTrust(s: AlertSource, url: string): LinkTrust {
  let h = '';
  let path = '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'other';
    h = u.hostname.toLowerCase().replace(/^www\./, '');
    path = u.pathname.toLowerCase();
  } catch {
    return 'other';
  }
  for (const base of [s.bidHost, s.signupHost]) {
    if (!base || !(h === base || h.endsWith(`.${base}`))) continue;
    if (!SHARED_HOSTS.includes(base)) return 'own';
    if (s.pathKey && (path === s.pathKey || path.startsWith(`${s.pathKey}/`))) return 'platform';
  }
  return 'other';
}

export function sourceById(id: string | null | undefined): AlertSource | null {
  return ALERT_SOURCES.find((s) => s.id === id) ?? null;
}

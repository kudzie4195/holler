# Bid-alert sign-up checklist: the 4 launch metros

For Kudzi. Written 2026-12-01 (branch `bid-inbox-4-metros`). Registry: `lib/signals/bid-inbox/sources.ts`.

**Use `bids@in.localholler.com` for every sign-up.** Do not use the `ops@` forwarder: forwarding breaks SPF/DKIM, so every draft from a
forwarded alert lands as "needs check".

Notes before you start:
- None of these were subscribed to by the agent, so nobody has seen a real alert yet. Once the first alert from each one arrives, check that
  its draft was matched to the right government.
- Some are vendor registrations, not a plain mailing list. They ask for a company name, address and tax ID (EIN). Use the Holler company
  (ColorLabPro, Inc.) only if you are OK with Holler being on record as a registered vendor there.
- Where the system lets you pick categories (NIGP / NAICS / commodity codes), pick broadly: construction, building maintenance, landscaping,
  janitorial, HVAC, plumbing, electrical, painting, roofing, auto repair, catering, printing, IT. Alerts only go out for the codes you pick.

## 1. Governments already in sources.ts (16)

| # | Government | Metro | Sign-up URL | What to do |
|---|---|---|---|---|
| 1 | New York City (City Record) | New York | https://a856-cityrecord.nyc.gov | Create a City Record Online account and turn on e-mail notices for procurement categories and agencies. |
| 2 | NYC Department of Education (City Record) | New York | https://a856-cityrecord.nyc.gov | Same account as #1: add the Department of Education to the agencies you follow. |
| 3 | Nassau County | New York | https://www.nassaucountyny.gov/list.aspx | CivicPlus Notify Me: enter the e-mail, tick the "Bid Postings" list(s), confirm the e-mail. |
| 4 | Hempstead (Town) | New York | https://www.hempsteadny.gov/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 5 | New Rochelle | New York | https://www.newrochelleny.gov/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 6 | Newark NJ | New York | https://www.newarknj.gov/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 7 | Clifton NJ | New York | https://www.cliftonnj.org/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 8 | Mount Vernon NY | New York | https://procurement.opengov.com/portal/mountvernonny | Create a free OpenGov vendor account, then press "Follow" on the Mount Vernon portal. |
| 9 | Chicago | Chicago | https://www.chicago.gov/city/en/depts/dps/isupplier/login-register.html | Register in the City's iSupplier portal and pick commodity codes so bid notices are e-mailed. |
| 10 | DuPage County | Chicago | https://www.dupagecounty.gov | Find the bid-notification sign-up on the Procurement / Bids page and subscribe. |
| 11 | Skokie | Chicago | https://www.skokie.gov/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 12 | Loudoun County | Washington DC | https://www.loudoun.gov/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 13 | Bowie | Washington DC | https://www.cityofbowie.org/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 14 | College Park | Washington DC | https://www.collegeparkmd.gov/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 15 | Laurel | Washington DC | https://www.cityoflaurel.org/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |
| 16 | Takoma Park | Washington DC | https://takomaparkmd.gov/list.aspx | CivicPlus Notify Me: tick "Bid Postings", confirm. |

Rows 1-16 come from the round 37 map; their URLs were built from the stored host and are not re-checked here. If a `list.aspx` page has
no "Bid Postings" list, look for "Bids" or "RFPs" on the same page.

## 2. New in this round: live in sources.ts (6)

| # | Government | Metro | Sign-up URL | What to do |
|---|---|---|---|---|
| 17 | DC government (Office of Contracting and Procurement) | Washington DC | https://ocp.dc.gov/node/557762 (eSourcing, upstream.dc.gov) | Register in eSourcing (free; tax ID needed; the User ID must be the e-mail address). Takes 24-48 business hours. OCP says eSourcing does not support Chrome or Apple OS: use Edge on Windows. Then set commodity codes under preferences. |
| 18 | Montgomery County MD | Washington DC | https://azex32.montgomerycountymd.gov/cvrs/ | Register in the Central Vendor Registration System (free) and pick the goods and services: the County e-mails matching opportunities. |
| 19 | Fairfax County VA | Washington DC | https://eva.virginia.gov | Register in eVA, Virginia's state portal (free to join; eVA charges fees on orders won, not on sign-up). Pick commodity codes: eVA e-mails a "Notice of Solicitation". One eVA account also covers other Virginia localities. |
| 20 | Arlington County VA | Washington DC | https://www.arlingtonva.us/Government/Programs/Budget-Finance/Purchasing | Use the PRISM+ "new supplier registration" link on that page and select the products and services for solicitation notifications. Not confirmed that the notice is an e-mail or that sign-up is free. |
| 21 | Chicago Public Schools | Chicago | https://lp.constantcontactpages.com/sl/39hQixl | CPS's own "notification of future contract opportunities" list: enter the e-mail and confirm. |
| 22 | NYCHA | New York | https://a856-cityrecord.nyc.gov | Same City Record account as #1: add the New York City Housing Authority to the agencies you follow. NYCHA itself points vendors to the City Record for bid notices. |

## 3. New in this round: pending, Philadelphia metro (6)

These rows are ready in `PENDING_SOURCES` but are not live: Philadelphia-area ZIPs fail the served-area test today, because
`lib/check/coverage.ts` counts only Socrata/ArcGIS feeds and Philadelphia's live feeds are Carto. A test fails the day that changes; then
move the rows into `ALERT_SOURCES`. You can sign up now; until then these alerts arrive unmatched and wait for your check.

| # | Government | Metro | Sign-up URL | What to do |
|---|---|---|---|---|
| 23 | City of Philadelphia (PHLContracts) | Philadelphia | https://www.phlcontracts.phila.gov/bso/ | Register as a vendor (guide: https://www.phila.gov/documents/phlcontracts-user-guides/). Put the e-mail on the General tab and pick NIGP codes: bid notices go to that address. eContract Philly (professional services) has no e-mail alerts, so skip it. |
| 24 | SEPTA | Philadelphia | https://epsadmin.septa.org/vendor/register/ | Register in SEPTA's eProcurement System and pick NAICS codes: "vendors will receive automatic notification of contracting opportunities". |
| 25 | School District of Philadelphia | Philadelphia | https://philasd.org/procurement/oracle-supplier-portal | Register in the Oracle Supplier Portal. At Step 3, add an address with the purpose "RFQ or Bidding" and this e-mail. At Step 5, pick specific categories, not the general ones. |
| 26 | City of Camden NJ | Philadelphia | https://camden.bidsandtenders.net/Module/Tenders/en | Create a free bids&tenders supplier account: registered suppliers are notified when an opportunity is posted. |
| 27 | Montgomery County PA | Philadelphia | https://www.publicpurchase.com/gems/montgomerycounty,pa/buyer/public/home | Register on Public Purchase (free) with Montgomery County (PA) and pick categories for the daily e-mail of matching bids. |
| 28 | Bucks County PA | Philadelphia | https://www.buckscounty.gov/list.aspx?Mode=Subscribe#bids | CivicPlus: "Sign up to receive a text message or email when new bids are added". Tick the bids list and confirm. |

## 4. Looked at and left out (no sign-up needed)

| Government | Metro | Why left out |
|---|---|---|
| Philadelphia Housing Authority | Philadelphia | Bonfire/Euna portal: terms-banned host. |
| Delaware County PA | Philadelphia | PennBid runs on Bonfire: terms-banned host. |
| City of Alexandria VA | Washington DC | Bonfire portal: terms-banned host. |
| Prince George's County MD | Washington DC | SAP Ariba registration. The county page names no e-mail alert, so no route was confirmed. |
| DC Public Schools | Washington DC | No vendor alert list found; solicitations are only posted on dcps.dc.gov. |
| DC Housing Authority | Washington DC | No procurement alert route found. |
| Cook County | Chicago | Bonfire: terms-banned host. |
| CTA | Chicago | Bids on Bonfire: terms-banned host. |
| Chicago Park District | Chicago | Bids on Bonfire: terms-banned host. |
| Chicago Housing Authority | Chicago | Supplier portal (supplier.thecha.org) only lets vendors view solicitations, and codes are used for invitations. No alert e-mail stated. |
| Jersey City | New York | BidNet Direct (dropped by owner). |
| Westchester County | New York | Hudson Valley / Empire State Purchasing Group, which is BidNet (dropped by owner). |
| Yonkers | New York | BidNet Direct (dropped by owner). |
| Suffolk County | New York | Has a real e-mail route (dpw.suffolkcountyny.gov/RFP: "e-mail notifications whenever new bids are posted" by NIGP code), but its seat (Riverhead 11901, and Hauppauge 11788) is outside the served area. Add it if Holler gets a Long Island feed. |

import { licenseKey } from '@/lib/licenses/company-row';
import type { LicenseRef } from '@/lib/licenses/attach';
import { contactNameFor } from './names';
import { violationOwnersEnabled } from './owner-switch';
import { hasLegalSuffix, HOME_BASED_RE, HOME_PRONE_RE } from './trade-name';
import { blockSiteAddress, cleanAddressPart, isBlockForm, sanitizeContacts } from './sanitize';
import type { ContactInput } from './types';
import { firstMoney } from '@/lib/signals/permit-value';
import { blockOfAddress } from '@/lib/signals/site-311';

/**
 * Contact extraction from one open-data row, driven by a per-dataset ContactSpec. Every column named in a spec was read from the
 * portal's own column list (spec.verifiedUrl) before it was added. Columns that can hold a private person (owner, applicant, tenant,
 * free-text descriptions, a contractor's personal full name) are never named in a spec, so they are never read here.
 */

/** The address the record is about. Members may see it; the public title and summary never change because of it. */
export interface SiteSpec {
  /** Joined with spaces, in order ("street_number street_direction street_name"). */
  addressFields: string[];
  cityField?: string;
  stateField?: string;
  zipField?: string;
  /**
   * Licences and inspections: emit the site only when the record's business name passed the organization check, so a home business
   * run under a person's name gives neither a name nor its home address.
   */
  onlyWithOrganisation?: boolean;
  /**
   * Round 46: the site is stored at BLOCK level only ("1800 block of ELM ST", lib/signals/site-311.ts blockOfAddress): never a house
   * number, nothing at all for an address with a unit. For business premises (TABC, Texas sales tax): only building permits keep an exact
   * address.
   */
  blockLevel?: boolean;
}

/**
 * A column that is explicitly a business, contractor company or (code violations only) property-owner name. The name rule follows the
 * role (names.ts contactNameFor): contractor -> contractor trade-name rule, owner -> institutional-owner rule (behind
 * HOLLER_VIOLATION_OWNERS_ENABLED), business -> licence rule (trade-name.ts cleanBusinessName, wider than the strict org.ts rule).
 */
export interface OrgSpec {
  role: 'business' | 'contractor' | 'owner';
  /** Tried in order; the first value that passes the role's name rule is used. */
  nameFields: string[];
  /**
   * Round 48 (D1-4), role 'business' only: the licence's DBA column. When the row has a DBA it alone is judged, as a TRADE name
   * (dba-name.ts: a venue word, no person in what is left, nothing shared with a person licensee in ownerNameFields); a DBA refused that
   * way gives no name, never the licensee. With no DBA, nameFields are tried as before. Absent: unchanged.
   */
  tradeNameField?: string;
  addressFields?: string[];
  cityField?: string;
  stateField?: string;
  zipField?: string;
  /** Only a dedicated business phone column of this organization. */
  phoneField?: string;
  /** More candidate business phone columns, tried in order after phoneField. Never an owner or homeowner phone. */
  phoneFields?: string[];
  /** The contractor's licence number column(s), tried in order. Stored only next to an organization name that passed. */
  licenseFields?: string[];
  /**
   * Round 20 (LIC): the two-letter state whose contractor licence file (lib/licenses/sources.ts) the numbers in licenseFields belong to.
   * When set, extractLicenseRefs reads the number even when the name column gives nothing, and the store looks it up in
   * holler_contractor_licenses at insert time (company licensees only). The number is never stored unless a company is found for it.
   * No spec sets it today: the only 10-metro permit feed with a licence column is Miami-Dade CONTRNUM, which round 19 keeps unfetched (a
   * Florida contractor licence belongs to the qualifier, a person). See the round 20 LIC report.
   */
  licenseState?: string;
  /**
   * A column that says what the named party is (DeKalb primaryContactType). When its value matches rejectType (owner, resident ...)
   * the party is skipped whole: no name, no phone.
   */
  typeField?: string;
  rejectType?: RegExp;
  /**
   * Allow-list for typeField: when set, the party is kept only when the type value matches this AND does not match rejectType. A missing
   * or empty type (the column is not in the layer, or the row leaves it blank) skips the party: it fails closed, never open.
   */
  acceptType?: RegExp;
  /**
   * Dallas shape: one string holding "NAME STREET, CITY, ST ZIP (phone)". The name is the text before the street address; the phone
   * is read from the tail; the street, city and ZIP of the string are never stored.
   */
  runTogether?: boolean;
  /**
   * Business licences (redo 1, rule 6): columns that say what the licence is for (category, NAICS description, facility type). When one
   * of them, or the name, reads as a home-based activity (trade-name.ts HOME_BASED_RE: daycare, child care, home occupation ...), the
   * business is not shown and its address is not stored, unless the name ends with a legal form.
   */
  homeFields?: string[];
  /**
   * Business licences (review 2): the row's OTHER name columns, the legal entity or the owner (legal_name, business_name,
   * ownership_name, business_owner_name). COMPARISON ONLY: a trade name with one unknown word is shown only when it shares no word with a
   * person named here (trade-name.ts rule L3). The value is never stored, shown or logged, and never becomes a contact through this key.
   */
  ownerNameFields?: string[];
  /** The record kind is an establishment (a food-establishment inspection): rule L3 needs no owner column. */
  storefront?: boolean;
}

/** Name + type column pairs (Chicago's contact_N_type / contact_N_name). */
export interface TypedPair {
  typeField: string;
  nameField: string;
  cityField?: string;
  stateField?: string;
  zipField?: string;
}

export interface TypedContractorSpec {
  pairs: TypedPair[];
  /** The type value must match this ... */
  acceptType: RegExp;
  /** ... and must not match this (owner, applicant, tenant, expediter ...). */
  rejectType: RegExp;
}

export interface ContactSpec {
  /** The portal URL the column names below were read from. */
  verifiedUrl: string;
  /** Date the columns were read (yyyy-mm-dd). */
  checkedOn: string;
  site?: SiteSpec;
  orgs?: OrgSpec[];
  typedContractors?: TypedContractorSpec;
  /**
   * 'sourced': every column below was read from the portal's own column list. 'assumed': some columns are candidates that could not be
   * read in the session that wrote the spec. A missing Socrata column is just an absent value; an ArcGIS layer rejects an unknown
   * outField, so the ArcGIS adapter drops the rejected field and asks again (arcgis.ts), never losing the rest of the row.
   */
  fieldStatus?: 'sourced' | 'assumed';
  /** Which columns of this spec are candidates (only meaningful when fieldStatus is 'assumed'). Everything else is sourced. */
  assumedFields?: string[];
}

export type ReadField = (field: string) => string;

/** Every column a spec reads (ArcGIS needs them in outFields). */
export function contactSpecFields(spec: ContactSpec | undefined): string[] {
  if (!spec) return [];
  const f: (string | undefined)[] = [];
  if (spec.site) f.push(...spec.site.addressFields, spec.site.cityField, spec.site.stateField, spec.site.zipField);
  for (const o of spec.orgs ?? []) f.push(o.tradeNameField, ...o.nameFields, ...(o.addressFields ?? []), o.cityField, o.stateField, o.zipField, o.phoneField, ...(o.phoneFields ?? []), ...(o.licenseFields ?? []), o.typeField, ...(o.homeFields ?? []), ...(o.ownerNameFields ?? []));
  for (const p of spec.typedContractors?.pairs ?? []) f.push(p.typeField, p.nameField, p.cityField, p.stateField, p.zipField);
  return [...new Set(f.filter((x): x is string => Boolean(x)))];
}

/**
 * Address parts joined with spaces. Each part is checked on its own first (sanitize.ts cleanAddressPart: no phone, email, link or role
 * word; for an organization's address lines no personal name either), so a bad second line ("ATTN JOHN SMITH 512-555-0199") is dropped
 * instead of riding on a good first line. For a site (`whole`), one bad part drops the whole address: a cut street is not the place.
 */
function join(read: ReadField, fields: string[] | undefined, whole = false): string {
  const raw = (fields ?? []).map((f) => read(f)).filter((v) => v.trim());
  const parts = raw.map((v) => cleanAddressPart(v, { names: !whole }));
  if (whole && parts.some((p) => !p)) return '';
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/** A phone at the end of a run-together string: "(817) 969-5050", "469-360-6479" or "/9722431100". */
const TAIL_PHONE_RE = /(?:\/|\s|^)\(?(\d{3})\)?[\s./-]*(\d{3})[\s.-]*(\d{4})\s*$/;
/** Where the street address of a run-together string starts: " 7501 US HWY", " \\1201 Main St", " PO BOX 12". */
const STREET_START_RE = /\s\\?(?:\d{1,6}[A-Za-z]?\s+[A-Za-z#]|p\.?\s?o\.?\s*box\b)/i;

/** Splits "ALL MASTERS PLUMBING 7501 US HWY 287, SuiteC4, ARLINGTON, TX 76001 (817) 969-5050" into the name part and the phone. */
export function splitRunTogether(value: string): { name: string; phone: string | null } {
  const v = value.replace(/\s+/g, ' ').trim();
  const m = STREET_START_RE.exec(v);
  const name = (m ? v.slice(0, m.index) : '').replace(/[,\\/\s]+$/, '').trim();
  const p = TAIL_PHONE_RE.exec(v);
  return { name, phone: p ? `${p[1]}-${p[2]}-${p[3]}` : null };
}

/** Record kinds that never get a contact or an exact address, whatever spec is configured (311 requests): at most a block-level site (round 20). */
export const NO_CONTACT_SUBTYPES: ReadonlySet<string> = new Set(['311']);

/**
 * Record kinds whose only possible contact is an owner company (round 18): a code violation may name the institutional company that
 * owns the property ("Owner on the public record"), never a person, never a phone, an email, an address or a site. Only while
 * HOLLER_VIOLATION_OWNERS_ENABLED is on (owner-switch.ts); off, a code violation gets no contact at all.
 */
export const OWNER_ONLY_SUBTYPES: ReadonlySet<string> = new Set(['violation']);

/** A site contact that names a BLOCK only ("2300 block of WEST 52 STREET", "41-00 block of BOWNE STREET"), with no name. */
export function isBlockSite(c: { name?: unknown; address?: unknown }): boolean {
  const name = typeof c.name === 'string' ? c.name.trim() : '';
  return !name && typeof c.address === 'string' && isBlockForm(c.address);
}

/**
 * Round 20 (NEXT): the one contact a 311 request may keep, a BLOCK-level site with no name ("2300 block of W 47TH ST", written by
 * lib/signals/site-311.ts site311Contact, or the New York whole-building heat block of socrata.ts). Anything else on a 311 row (an exact
 * address, a name, a phone, an e-mail) fails this test. Round 21: the block test is the one shared rule (sanitize.ts blockSiteAddress).
 */
export function isBlockSiteContact(c: { role?: unknown; name?: unknown; address?: unknown; phone?: unknown; email?: unknown } | null | undefined): boolean {
  if (!c || c.role !== 'site') return false;
  const named = typeof c.name === 'string' && c.name.trim().length > 0;
  return !named && !c.phone && !c.email && blockSiteAddress(c.address) !== null;
}

/**
 * Round 20 integration (SALES privacy, defence in depth): a RESIDENTIAL sale (home, condo, multi-family) never keeps a contact. The sale
 * parser already writes none (lib/signals/adapters/sales.ts); this rule holds it at every write too, so a stale or wrong contact can never
 * store a home's house number. Only a commercial sale ("Commercial property sold in ...", sales.ts saleTitle) may keep its nameless site.
 */
export function isResidentialSaleRecord(subtype: unknown, title: unknown): boolean {
  return typeof subtype === 'string' && subtype.trim().toLowerCase() === 'sale' && !(typeof title === 'string' && /^Commercial property sold in /.test(title));
}

/**
 * The contacts a record of this kind may keep: for a 311 request only a block-level site (round 20 owner decision: at most a block, never a
 * house number; isBlockSiteContact), only role 'owner' for a code violation (and none at all while the owner switch is off), and never role
 * 'owner' for anything else. Used at extraction and again before any write (lib/signals/store.ts).
 * `subtype` is matched trimmed, any case. `ownersOn` defaults to the HOLLER_VIOLATION_OWNERS_ENABLED switch.
 */
export function contactsAllowedFor<T extends { role: string }>(subtype: unknown, contacts: readonly T[] | null | undefined, ownersOn: boolean = violationOwnersEnabled()): T[] {
  const list = Array.isArray(contacts) ? contacts : [];
  const k = typeof subtype === 'string' ? subtype.trim().toLowerCase() : '';
  // Round 20 (NEXT 311 rule, r20-ship review P1-1, one gate since round 21): a 311 request keeps at most a nameless site at BLOCK level
  // with no phone or e-mail (a property-condition request, or a whole-building NYC heat request; socrata.ts). An exact address, a business
  // or anything else is dropped here, before any write.
  if (NO_CONTACT_SUBTYPES.has(k)) return list.filter((c) => isBlockSiteContact(c as unknown as Parameters<typeof isBlockSiteContact>[0]));
  if (OWNER_ONLY_SUBTYPES.has(k)) return ownersOn ? list.filter((c) => c?.role === 'owner') : [];
  return list.filter((c) => c?.role !== 'owner');
}

/**
 * The project value a permit row declares: the first plausible amount among the dataset's valueFields (permit-value.ts parseMoney). Separate from
 * the contacts so a dataset with a value column and no contact spec still gets it. Never throws.
 */
export function extractJobValue(read: ReadField, valueFields: readonly string[] | undefined): number | null {
  if (!valueFields?.length) return null;
  try {
    return firstMoney(valueFields.map((f) => read(f)));
  } catch {
    return null;
  }
}

/**
 * Contacts for one row: organizations first in the order the spec lists them, then the site. Sanitised (lib/contacts/sanitize.ts: every
 * address cut after the street suffix and one unit, state a US code, city only the dataset's own city or place words), de-duplicated and
 * capped at 6. Never throws. `subtype` is the dataset's record kind: a 311 request gets no contact at all, and a code violation gets
 * only an owner company (role 'owner', registered-company rule, name only), even when a spec is configured for it by mistake.
 */
export function extractContacts(
  read: ReadField,
  spec: ContactSpec | undefined,
  place: { city: string; state: string },
  subtype?: string,
): ContactInput[] {
  if (!spec) return [];
  if (subtype !== undefined && NO_CONTACT_SUBTYPES.has(subtype)) return [];
  const ownerOnly = subtype !== undefined && OWNER_ONLY_SUBTYPES.has(subtype);
  // The owner switch is off: a code violation reads nothing at all (no owner column is even read).
  if (ownerOnly && !violationOwnersEnabled()) return [];
  try {
    const orgs: ContactInput[] = [];
    for (const o of spec.orgs ?? []) {
      // An owner company only on a code violation, and a code violation carries nothing else (no site, no business, no contractor).
      if ((o.role === 'owner') !== ownerOnly) continue;
      if (o.typeField) {
        const t = read(o.typeField);
        if (o.acceptType && !o.acceptType.test(t)) continue; // allow-list, fails closed on a blank or missing type
        if (o.rejectType && o.rejectType.test(t)) continue;
      }
      let name: string | null = null;
      let runPhone: string | null = null;
      let viaRow = false;
      let tradeName = false;
      const dba = o.role === 'business' && o.tradeNameField ? read(o.tradeNameField) : '';
      if (dba.trim()) {
        name = contactNameFor('business', dba, { ownerNames: (o.ownerNameFields ?? []).map((x) => read(x)), tradeName: true });
        if (!name) continue; // a refused DBA never falls back to the licensee
        tradeName = true;
      }
      for (const f of tradeName ? [] : o.nameFields) {
        const raw = read(f);
        if (o.runTogether) {
          const parts = splitRunTogether(raw);
          name = contactNameFor(o.role, parts.name);
          runPhone = parts.phone;
        } else if (o.role === 'business') {
          // The licence rule with the row: its other name columns (never the column being read) are compared, never stored (redo 2).
          const ownerNames = (o.ownerNameFields ?? []).filter((x) => x !== f).map((x) => read(x));
          name = contactNameFor(o.role, raw, { ownerNames, storefront: o.storefront });
          viaRow = Boolean(name) && !hasLegalSuffix(name);
        } else {
          name = contactNameFor(o.role, raw);
        }
        if (name) break;
      }
      if (!name) continue;
      // Redo 1, rule 6: a licence for a home-based activity names nobody (and stores no address) unless the name has a legal form.
      if (o.role === 'business' && !hasLegalSuffix(name) && (HOME_BASED_RE.test(name) || (o.homeFields ?? []).some((f) => HOME_BASED_RE.test(read(f))))) continue;
      // Review 2: a licence name without a legal form is dropped when a category column reads as a home-prone activity.
      if (viaRow && (o.homeFields ?? []).some((f) => HOME_PRONE_RE.test(read(f)))) continue;
      if (o.role === 'owner') {
        // The owner on the public record: the company name only. Owner phones, emails, addresses and ids are never read.
        orgs.push({ role: 'owner', name, address: null, city: null, state: null, zip: null, phone: null });
        continue;
      }
      let phone: string | null = null;
      for (const f of [o.phoneField, ...(o.phoneFields ?? [])]) {
        const v = f ? read(f) : '';
        if (v) {
          phone = v;
          break;
        }
      }
      let license: string | null = null;
      // Round 20 (LIC): with a licence state the number is a LOOKUP KEY only (extractLicenseRefs): it is never stored on the contact as
      // read, because the licence may belong to a person (a qualifier). A company found for it in the licence file brings it back.
      for (const f of o.licenseState ? [] : (o.licenseFields ?? [])) {
        const v = read(f);
        if (v) {
          license = v;
          break;
        }
      }
      orgs.push({
        role: o.role,
        name,
        address: join(read, o.addressFields) || null,
        city: o.cityField ? read(o.cityField) || null : null,
        state: o.stateField ? read(o.stateField) || null : null,
        zip: o.zipField ? read(o.zipField) || null : null,
        phone: phone ?? runPhone,
        ...(license ? { license } : {}),
        ...(tradeName ? { tradeName: true as const } : {}),
      });
    }
    const t = ownerOnly ? undefined : spec.typedContractors;
    if (t) {
      for (const p of t.pairs) {
        const type = read(p.typeField);
        if (!type || !t.acceptType.test(type) || t.rejectType.test(type)) continue;
        const name = contactNameFor('contractor', read(p.nameField));
        if (!name) continue;
        orgs.push({
          role: 'contractor',
          name,
          address: null,
          city: p.cityField ? read(p.cityField) || null : null,
          state: p.stateField ? read(p.stateField) || null : null,
          zip: p.zipField ? read(p.zipField) || null : null,
        });
      }
    }
    const out = [...orgs];
    const s = spec.site;
    if (s && !ownerOnly && (!s.onlyWithOrganisation || orgs.some((c) => c.role === 'business'))) {
      const joined = join(read, s.addressFields, true);
      // Round 46: a block-level site keeps the block or nothing.
      const address = joined && s.blockLevel ? blockOfAddress(joined) : joined;
      if (address) {
        out.push({
          role: 'site',
          name: '',
          address,
          city: (s.cityField && read(s.cityField)) || place.city,
          state: (s.stateField && read(s.stateField)) || place.state,
          zip: s.zipField ? read(s.zipField) || null : null,
        });
      }
    }
    return sanitizeContacts(out, { datasetCity: place.city });
  } catch {
    return [];
  }
}

/**
 * Round 20 (LIC): the contractor licence numbers a PERMIT row carries for a state with a licence file (OrgSpec.licenseState), for the
 * insert-time lookup (lib/licenses/attach.ts). Transient: never stored, never written to a sample, never logged. Only role 'contractor',
 * only record kind 'permit'. Never throws.
 */
export function extractLicenseRefs(read: ReadField, spec: ContactSpec | undefined, subtype?: string): LicenseRef[] {
  if (!spec || subtype !== 'permit') return [];
  const out: LicenseRef[] = [];
  try {
    for (const o of spec.orgs ?? []) {
      if (o.role !== 'contractor' || !o.licenseState || !/^[A-Z]{2}$/.test(o.licenseState)) continue;
      if (o.typeField) {
        const t = read(o.typeField);
        if (o.acceptType && !o.acceptType.test(t)) continue;
        if (o.rejectType && o.rejectType.test(t)) continue;
      }
      for (const f of o.licenseFields ?? []) {
        const k = licenseKey(read(f));
        if (k) {
          out.push({ state: o.licenseState, number: k });
          break;
        }
      }
    }
  } catch {
    return [];
  }
  return out.slice(0, 3);
}

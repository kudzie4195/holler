/**
 * Round 48 review P1: when a permit-type text counts as a BUILDING permit, the only record kind that may keep an exact street address
 * (owner rule: exact address for building permits only, block level for everything else). An ALLOW-list: the type must name building or
 * trade work, and must not name a complaint, violation, inspection, use, occupancy, lodging, rental, health, alcohol, noise, zoning or
 * land record, whatever else it says ("Residential Use Permit", "Building Code Violation", "Commercial Health Inspection" are not building
 * permits). Review D1-1: an enforcement notice or order, an unsafe structure, a sale, and a building for a shelter, group home, child care
 * or day care, boarding or rooming house are refused too (a place that should not be pinpointed), and so is a fence (zoning work in Fairfax
 * County): all of those stay at block level. Pure, no import. Used by the Fairfax upload (fairfax-upload.ts) and the Prince George's Momentum layer (pgcounty-momentum.ts).
 */

/** Words that name building or trade work. */
export const BUILDING_WORK_RE =
  /\bbuilding\b|\balteration|\baddition\b|\bnew construction\b|\bconstruction\b|\bmechanical\b|\belectrical\b|\bplumbing\b|\bgas\b|\broof(?:ing)?\b|\bdemolition\b|\bdemo\b|\bdeck\b|\bpool\b|\bhvac\b|\bremodel|\brenovation|\brepair\b|\bfire protection\b|\bsprinkler|\bsolar\b|\bretaining wall\b|\bporch\b|\bshed\b|\bgarage\b|\bsiding\b|\bwindows?\b|\bfoundation\b|\bstructural\b|\binterior finish|\btenant (?:fit|finish)/i;

/** Words that make a type something other than a building permit, even when it also names building work. */
export const NOT_BUILDING_RE =
  /complain|violation|\binspection|\bnotice|\border|\bunsafe|\bsales?\b|\bshelter|\bgroup home|\bchild ?care|\bday ?care|\bboarding|\brooming|\bfence|\bcode (?:case|enforcement|compliance)|\bproperty maintenance|\buse\b|\boccupan|\boccupation|\blodging|\bshort[- ]term|\brental|\bhealth|\balcohol|\bliquor|\bnoise|\bzoning|\bgrading|\bland disturb|\bsite plan|\bright[- ]of[- ]way|\brow\b|\bsign\b|\bsignage|\btree\b|\baccessory living|\bliving unit|\bhome occ|\bfire marshal|\bspecial event|\bvending|\bpeddl|\bcertificate/i;

/** True only for a type that names building or trade work and nothing on the refusal list. A blank type is not a building permit. */
export function isBuildingPermitType(text: string | null | undefined): boolean {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return false;
  return BUILDING_WORK_RE.test(t) && !NOT_BUILDING_RE.test(t);
}

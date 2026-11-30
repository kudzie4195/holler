# Handover — Holler (localholler.com) — 2026-11-23 → Fable

Repo `kudzie4195/holler`. Production = `origin/main` **529f47d**, LIVE on localholler.com (Vercel `prj_JevAUpnDAi93CGHrDb9nkxuwBiDV`, team `kudzie4195s-projects`, deployment `dpl_FePzDxtWs72hi1SV2UifHXei1JfA` READY). Supabase `ksctghdtklufgxblueqp` (shared with DuroBay, ColorLab Pro, CloverMap, MapleCub — **never touch those products' settings**).

Owner: Kudzi, solo founder, Atlanta. Operator: ColorLabPro, Inc. Wants direct, concise answers; pushes back on hedging.

---

## The strategy (locked 2026-11-23)

**Product.** Website only — no mobile app in the pitch. Small home-service businesses get weekly cards built from public records (permits, code violations, 311, storms, new businesses). Residential addresses are **block level**; exact addresses only for building permits; never a private person's name.

**Customer.** Owner-operators, 1–5 people, found through TikTok, Instagram, Facebook groups and Reddit. Not agencies, not enterprises, no phone sales — the owner has no time for calls.

**Promise.** "See where the work is near you this week." (Owner chose this wording 2026-11-23 over "…where the jobs are…" and "Where to hang and flyer this week".) Never "knock doors" — the data cannot support it.

**Marketed now** (everything else open for sign-up but no marketing claims):
| | Atlanta | Austin | Charlotte | Raleigh |
|---|---|---|---|---|
| Landscaping + lawn care | yes | yes | yes | yes |
| Exterior (gutters + pressure washing) | **limited** | later | yes | yes |

Chicago and DC added in March (their gutters/handyman data is the deepest). Pest, plumbing, handyman and painting are **not** marketed anywhere — measured as empty or thin.

**Pricing.** Solo $7.99/mo or $79.99/yr; Pro $13.99/mo or $139.99/yr. No third tier before 31 Mar. Trial moving from 60 to **30 days, no card**; existing trials keep their end dates.

**OPEN DECISION the owner raised at 13:33 and has not answered:** launch free. My recommendation on record: do **not** go all-free (it deletes the willingness-to-pay question, and a 60-day no-card trial is already functionally free). Instead a **permanent free tier** — public ZIP page + weekly email for 1 ZIP and 1 trade — with paid plans visible and the door hangers + address lists behind the paid line. If the owner says yes, pull the free ZIP page from Phase B into Phase A and add a 1-ZIP free email tier. **Ask before building this.**

**Goal.** ~100 paying / ~$1,000 MRR by end of May 2027, deliberately small, plus an audience and a consented aggregated outcome-data asset.

## How we win
1. **Honesty as positioning.** Every competitor oversells coverage. Per-city-per-trade gating (live / limited / waitlist) turns thin data into trust and builds the city-vote waitlist.
2. **Cheapest in the market.** $7.99 against Angi/Thumbtack at $15–100 **per lead**, HailTrace $65–119/mo, Construction Monitor ~$96/mo, ConstructConnect from $199/mo.
3. **The tools, not the feed.** Printable door hangers and address lists are what members actually use; the feed alone is a commodity.
4. **Free data moat through outcomes,** not records. Public records are copyable; "which signals turned into work, by trade and area" is not. The one-tap outcome button already exists.
5. **Content from the product.** Weekly videos screen-recording real maps; the free ZIP page is the landing page for every video.
6. **Spring is the selling season.** Dec–Feb builds the audience; push paid 15 Feb – 15 Apr.

---

## Shipped this session

| What | SHA | Status |
|---|---|---|
| Rounds 18–19: two-channel consolidation, 10-metro coverage, 60-day trial, full Spanish site | `e3a4fcc` (PR #8) | **PUSHED + LIVE** |
| Rounds 20–21: scorecard, violation/sale/licence feeds on probation, page-watch bids, new-business + CO feeds, NYC heat block-level contact, known-builder names, 311 point rounding | `529f47d` (PR #11, included PR #10) | **PUSHED + LIVE** |
| Migrations 0028 (60-day trial) + 0030 (contact owner role) | — | **APPLIED to live DB** (verified by SQL) |

Alert quality, measured on 21,366 live records and independently recomputed: **26,919 → 3,949** alert pairs. NY HVAC urgent cards **~1,070 in 5 days → 45**. Worst urgent rate 9.0/day, worst heads-up 21.1/day. All invariants 0. Replay anchor: **4,985 / 3,949 / 9.0 / 21.1, RESULT PASS** — if a change moves these, explain every pair or revert.

Privacy defects caught by independent review and fixed before production: Chicago home-based business addresses on public pages; NYC heat exact addresses in public summaries; person-DBA licence holders stored as companies; confidential Miami-Dade cases; inspector names in printed status lines; unchecked fetching of 16 government sites.

## In flight — two workers, uncommitted

| Branch | Worktree | Doing | Next step |
|---|---|---|---|
| `r23-email` | `/home/claude/wt/r23-email` (12 files dirty) | Rebuilding the member alert digest: address-first hierarchy, ≤5 lines/card, one action button per card, table-based cards, "Not confirmed"/"Source" moved out of every card to one footer line, empty-week state, dark mode, readable plain text, Spanish parity. Writing rendered previews to `/home/claude/gates/r23/out/` (01-atl-landscaping.html … 05 Spanish, plus 00-before-after.html). | Let it finish; read `/home/claude/gates/r23/EMAIL-report.md`; **independent review before merge** |
| `r23-phasea` | `/home/claude/wt/r23-phasea` (33 files dirty) | All 21 Phase A items: home H1 + OG, delete app mentions, city×trade coverage gating (live/limited/waitlist, no trial CTA on waitlist ZIPs), trial → 30 days with existing trials protected, sign-up trade list + "Pressure washing" choice, consent box + privacy paragraph, sell hangers/lists, share previews, Spanish CTA bug. Screenshots to `/home/claude/gates/r23/out/phasea/`. | Let it finish; read `/home/claude/gates/r23/PHASEA-report.md`; **independent review before merge** |

Both branches are cut from `529f47d`. They are told not to touch each other's files: email owns `lib/email/templates.ts`, `lib/email/notify-logic.ts`, `app/api/cron/notify/route.ts`. **One known overlap:** the email must use the same "can act on it" sort as FIXLIST row 23.

## Blocked

| What | Why | What unblocks it |
|---|---|---|
| Promoting any of the ~30 probation feeds | Sandbox cannot reach city portals; every column name is unverified | **Owner** runs the probes in LAUNCH.md "Round 20/21 order" and pastes results |
| Page-watch bid pages + the Houston permit page | Ship behind `termsChecked: false` by design — no request goes out until the owner records each site's robots + terms check | Owner records robots URL, terms URL and date per source, then sets `HOLLER_PAGE_WATCH_ENABLED` |
| Migration 0037 (round stored 311 points) | Must run **9 days after** the 2026-11-23 deploy or heat complaints stop counting toward their building's 3-in-48h | Owner runs it on/after **2026-12-02** |
| Merging anything to `main` | This session's permissions deny merge/push-to-main | Owner clicks merge on the PR |
| `apply_migration` | Denied in this session all along | Owner runs SQL in the Supabase editor |
| Builders panel | 48/60 real company names accepted, bar was 54 | Ships behind `HOLLER_BUILDERS_PANEL_ENABLED` (off); needs real permit-data measurement |
| Bluesky posting | Login returns 401 | Owner fixes credentials |

## Next actions, P0 → P2

**P0 — finish and ship Phase A + the email (this is the launch gate)**
1. When both workers hand back, read `/home/claude/gates/r23/PHASEA-report.md` and `EMAIL-report.md`.
2. Run an **independent reviewer (fresh agent, not a fork)** on each branch: attacker-framed, recompute. Pattern and prior examples: `/home/claude/gates/r22/review/`, `/home/claude/gates/r20/review/`. Non-negotiables to attack: no private person anywhere; block level held for violations/311/sales; exact address only for permits; no "lead"/"leads" as a noun, no "guaranteed"/"you will win"/"they need you"; weather never states damage; a permit never states a vendor is chosen; links say "public source"; unsubscribe + postal footer intact (CAN-SPAM); Spanish parity with english-leak tests passing.
3. Fix findings, merge both branches into one branch from `origin/main`, run the six-level bug bash (`anthropic-skills:bug-bash`), open ONE PR, tell the owner to merge.
4. Gates on every branch, clean committed tree: `npm run build`, typecheck, `vitest --pool=forks --maxWorkers=2` 0 failed, eslint 0 errors, `npm run replay:rules` unchanged. Before any build: `pgrep -af "next build"` and wait. **Never kill a process you did not start** (~7 GB RAM shared).

**P0 — answer the free-tier question with the owner** (see OPEN DECISION above). It changes Phase A scope.

**P1 — December work, in this order** (all in `/home/claude/gates/r23/FIXLIST.md` Phase B with exact file paths)
5. **Print the DeKalb violation heading** — `lib/signals/adapters/arcgis-datasets.ts:223` has `titleFields: []`. Turns 12 Atlanta lawn + 31 junk-removal cards from "property violation" into something usable. Check whether stored rows can be backfilled or only new ones improve.
6. **Permit relabel** — `lib/signals/lead-rules.ts` ~867, 982, 994, 1007, 1047: demolition → junk removal; new-build → fencing, cleaning, lawn, landscaping; pool → landscaping; addition → painting. **Do not promote remodel permits** (the contractor already has that job). Measured effect: worth-$8 cells **33 → 65** with no new data source. Then re-probe and start marketing fencing + junk removal.
7. **Sort the day-1 feed and the email by "can act on it"** — exact address, then visible-problem block, then the rest: `lib/signals/match.ts:347` (pickHits), `lib/signals/backfill.ts`, `lib/signals/score.ts`. 36 of 112 day-1 feeds currently contain no alert; median usable card is 7 days old on sign-up day.
8. **One project = one card** — `lib/signals/alert-dedupe.ts`. Five townhome permits on one street currently show as five cards.
9. **Free public ZIP page** (2–4 days) — top 3–5 cards for marketed trades + door-hanger PDF behind an email; reuse `lib/lists/core.ts` and `components/lists/door-hanger.tsx`; indexable; new route. **Pull to Phase A if the owner says yes to the free tier.**
10. Cut the `/check` JS bundle (5 MB / 985 KB gzipped — it ships the whole US ZIP table): `components/area-waitlist.tsx:7-8,22-24`, `components/check-form.tsx:4-5,33`.
11. Home map off Chicago `60614` onto an Atlanta ZIP: `lib/seo/home-map.ts:22`, `lib/seo/home-live.ts:163`.
12. Week-1 emails on day 0/2/7 through the existing lifecycle job: `app/api/cron/lifecycle/route.ts`, `lib/lifecycle/select.ts`.

**P2 — before mid-February**
13. Founder price + spring pass copy; give-a-month referral as a hand-managed Stripe coupon.
14. Rerun `scripts/trade-coverage.ts` (`npm run score:trades`) and `/home/claude/gates/r22/scripts/verdict.py` on 1 Jan and 1 Feb; update the coverage table; prepare Chicago + DC content.
15. **Cut or keep nothing new.** 12 things are explicitly parked in FIXLIST: page-watch bids, licence files, builders panel, sales sources, stage updates, violation owners, business lookup, county feeds, four unmarketed trades, store/RevenueCat trial text, the Canada channel.

**MapleHoller (Canada)** is a separate channel. Brief already delivered: `/home/claude/gates/r20/MAPLEHOLLER-canada-brief.md`. Park it until US Holler shows traction; best cities Calgary (Socrata, adapter exists) + Toronto, then Montréal (French). No hail/storm-report feed exists in Canada — the roofer story is weaker there.

## Gotchas / don't-do

**Standing rules from the owner**
- Never post, publish, submit for review, buy anything, or accept terms. Prepare it and log it under NEEDS KUDZI in `LAUNCH.md`.
- Never change anything in DuroBay or ColorLab Pro.
- Run the 6-level bug bash before calling any code change done. Preview before production.
- No secrets in chat or commits.

**Technical footguns**
- `npm run replay:rules` **rewrites fixed output paths** under `/home/claude/gates/r19/` (RULES-replay.txt, data/rules-after.jsonl). Redirect output elsewhere or accept the identical rewrite.
- Turbopack rejects **symlinked** node_modules. Hard-link instead: `cp -al <existing>/node_modules <new>/node_modules`.
- Zsh eats `$var:field` in git commands — quote as `"${r}:lib"`.
- Supabase query builders are **thenables, not Promises** — `.catch()` silently breaks.
- Code must work with migrations NOT applied: PGRST204/42703 for a missing column, PGRST205/42P01 for a missing table. Live DB has 0001–0025, 0028, 0030, 0031, 0032. **Not applied:** 0026, 0027, 0036, 0037.
- Next.js 16 with cacheComponents — read `AGENTS.md` and `node_modules/next/dist/docs` before fighting the framework.
- Shell curl cannot reach city portals or localholler.com. WebFetch works on localholler.com. Supabase REST is reachable read-only.
- Free Firecrawl plan: 1,000 credits/month, renewing. The "500" figure is the code's own cap in `lib/firecrawl/budget.ts`.
- Migration numbers: LAUNCH.md records 0029, 0033–0035, 0038 as unused. Phase A's 30-day trial migration takes one of them.

**Process**
- Independent review must be a **fresh agent, never a fork** — a fork inherits context and destroys the isolation.
- Workers must never orchestrate (no nested subagents).
- Owner actions stay separate from code changes in every report.

## Verification state

**Verified against ground truth**
- Production = `529f47d`: live WebFetch of localholler.com shows "Records near you, sorted for your trade.", 60-day trial, correct prices, app section present — all matching main. The earlier "14 days free" sighting was a stale read; **there is no deploy gap.**
- Migrations 0028 + 0030 applied: `holler_trial_db_check()` returns 60/60/60; contact role check includes `owner`; 0 Stripe subscriptions needing repair.
- Tables present: `holler_signal_archive`, `holler_events`, `holler_attribution`. Absent by design: `holler_work_profiles`, `holler_business_lookup`, `holler_contractor_licenses`.
- Alert replay and the 22-city scorecard reproduce exactly; the DATA worker's method reproduced all 190 cells of `/tmp/extra-grid.json`.
- Gates at 529f47d: build, typecheck, eslint clean; 10,638 tests passing.

**Measured, uncomfortable, and load-bearing**
- **33 of 112** launch trade×city combinations give a first week worth $8. 33 thin, **46 empty**. Dallas, Houston, Phoenix, Miami, Philadelphia: empty for every trade.
- Atlanta lawn care: **0 of 15** sampled cards actionable this week (11 read "DeKalb property violation" with no type).
- Atlanta exterior: 1 actionable card in 14 days by hand reading, though the engine scores the cell 18/13 → marketed as **limited**.
- Pressure washing: not a trade, only a keyword; ~4.7% of nearby records are washing-relevant.
- Trade-by-metro: 8 of 41 trades clear the bar across 22 centres (0 of 41 across the original 10 metros).

**UNVERIFIED**
- Trial-to-paid rate and social reach — no users yet. Plan on **6%**, not the bull case's 12%. 100 mostly-Solo customers is ~$800–900 MRR, not $1,000.
- Spring card volume — estimated ~2× for lawn where a grass-violation feed exists, ~1.3× for landscaping. Not measurable from the winter export.
- Every probation feed's columns, freshness and volumes.
- No real-inbox test of the new email; no real browser/device test of the new pages.
- Legal: CAN-SPAM/TCPA/fair-housing/public-records-use notes are general knowledge, not counsel. Owner needs a 30-minute lawyer read before outreach and before the first paying customer.

## Kill / continue checkpoints (owner's gates)

| Date | Continue if | Else |
|---|---|---|
| 7 Dec | Phase A shipped; 10 videos posted; 7 phone probes each show ≥5 cards worth acting on | stop posting until Phase A ships; drop any failing city×trade |
| 31 Dec | 30 posts; 1,500 tagged visits; 50 trials in live cells; <40% of trials in empty cells | under 20 trials → cut to Atlanta + Austin, two trades, change the video format |
| 15 Jan | ≥3 paid or cards on file; ≥5 "useful"/"led to work" taps | message 10 lapsed trials; fix week 1 before more videos |
| **15 Feb (hard gate)** | 150 trials; **10 paying; ≥6% on 100 ended trials**; 3 reported jobs | under 5 paying on 100 ended trials → the feed as built does not sell. Stop adding sources; choose list-only, free-plus-another-line, or park it |
| 31 Mar | 35 paying; cancellations <8%/mo; 25% of new paid annual | under 20 → two best cities only, reset goal to 50 |
| 30 Apr | 65 paying | under 40 → content only, no new builds |
| 31 May | 100 paying or $1,000 MRR | 50–99 with churn <8% → continue; under 50 → leave running or close |

## Reference files (all on the build machine)

| File | What |
|---|---|
| `/home/claude/gates/r23/FIXLIST.md` | **The master list: 63 items, file paths, type, phase** |
| `/home/claude/gates/r22/review/VERDICT.md` | Independent verdict: holes, decisions, 25-step list, checkpoints |
| `/home/claude/gates/r22/SITE-audit.md` | Website walkthrough, 19 items with exact lines |
| `/home/claude/gates/r22/DATA-reality.md` | Measured first-week value per trade × city |
| `/home/claude/gates/r22/BEAR-case.md` / `BULL-case.md` | Opposing arguments with sources |
| `/home/claude/gates/r20/CITIES-research.md` + `data/cities-inventory.csv` | 100 US + 20 CA cities, tiered |
| `/home/claude/gates/r20/HIDDEN-research.md` + `data/counties-inventory.csv` | Deeper dig; county-vs-city answer |
| `/home/claude/gates/r20/TOOLS-research.md` | changedetection.io / Docling / Crawlee verdict (skip all three; build page-watch at $0) |
| `/home/claude/gates/r20/MAPLEHOLLER-canada-brief.md` | Canada brief for the other channel |
| `/home/claude/wt/r21-ship/LAUNCH.md` | Owner checklist + NEEDS KUDZI |

---

## What Fable is asked to do

1. **Quick check + tighten.** Review this handover and the two in-flight branches against the measured files. Where a number in this document, in `FIXLIST.md` or in `VERDICT.md` is too conservative *and the data supports raising it*, raise it and show the evidence — the permit relabel (33→65 cells) is the clearest candidate; also check whether the DeKalb heading fix plus "can act on it" sorting raises the live/limited/waitlist table, and whether more trades or cities can honestly move to "live". **Do not raise a number the data does not support** — the whole positioning is honesty.
2. **Make the code and the output look better.** The alert email rebuild is in flight; extend the same standard to the member feed, the card component, the lists and hanger pages, and the public city pages. Keep the design-token discipline in `lib/email/theme.ts` and `app/globals.css`.
3. **Then ship:** review → fix → merge → bug bash → one PR → tell the owner to merge.

---

# STATE AT HANDOVER (appended 2026-11-23, both workers finished)

Both in-flight branches are **committed, gated and NOT pushed**. Nothing is merged; no PR is open. Fable picks up at **independent review**.

## Branch 1 — `r23-email` @ `827a194`
Worktree `/home/claude/wt/r23-email`. Report `/home/claude/gates/r23/EMAIL-report.md`. Previews `/home/claude/gates/r23/out/` (`00-before-after.html`, `01-atl-landscaping.html`, `02-atl-gutters.html`, `03-chi-handyman.html`, `04-empty-week.html`, `05-atl-landscaping-es.html`, each with a `.txt` twin). Every preview card is a real row from `gates/r19/data/signals-14d.json`.

Gates: build 0 · typecheck 0 · vitest **452 files / 10,672 passed / 0 failed / 3 skipped** · eslint 0 errors, 0 warnings. Logs `gates/r23/logs/EMAIL-*.log`.

What it does: a card is now ≤5 rows — chip, address or place at 20 px bold (loudest line), one meta line (title · time · value · bid · "public source"), one reason sentence, one 44 px action. Cards are separated one-cell tables (Outlook's Word engine). One action per card into **existing** routes: exact-address permit → `/app#card-<matchId>`; block-level → `/app/lists/area?trade=…` or `/app/lists/door-hanger`; weather → `?storm=1`. `components/feed.tsx` renders the `id="card-<matchId>"` anchor and the cron passes `matchId`. Dropped: `kind`, `next`, dataset name/date label, per-card "What is uncertain" (kept only on weather/storm/disaster/quake). Honesty moved to one closing line, not removed. Privacy enforced in the email: exact street only for the permit family, hundred-block otherwise, with a test for a non-permit row carrying a house number. Quiet week sends a real email. Dark mode via a `<style>` block with inline light values beneath. `tests/email/digest-r23.test.ts` = 34 tests; 36 new i18n keys all with Spanish entries.

Flagged by the worker, decide in review:
- `alt=""` kept on the brand mark (it sits beside live "HOLLER" text; alt would read "Holler Holler"). One-line change in `emailHeader()` if you disagree. Pinned at `tests/email/theme.test.ts:85`.
- Storm **address list** (`/app/lists/storm?id=`) not linked — it 404s unless the report still qualifies under `stormListLabel`, which the email cannot see. Storm cards get the storm hanger instead.
- Subject target was ~45 chars; a Chicago/DeKalb hundred-block reaches 53–54. The worker refused to shorten "7700 block of X" to "7700 X" (reads as an exact address). **I agree with that call.**
- Two snapshots and the four `mail` hash lines in `tests/enrich/english-unchanged.test.ts` were deliberately rebaselined; its plan/card/contact hashes from base `8bee203` are untouched.

## Branch 2 — `r23-phasea` @ `b9bb161`
Worktree `/home/claude/wt/r23-phasea`. Report `/home/claude/gates/r23/PHASEA-report.md`. 107 files, +1,837/−849. Screenshots + HTML at 375 px in `gates/r23/out/phasea/` (18 files).

Gates: build 0 · typecheck 0 · vitest **452 files / 10,646 passed / 0 failed** (baseline 451/10,638) · eslint 0 errors, 0 warnings · `npm run replay:rules` **4,985 / 3,949 / 9.0 / 21.1 RESULT PASS**, byte-identical. Logs `gates/r23/logs/PHASEA-*.log`.

Done: H1 "See where the work is near you this week." verbatim + Spanish twin, meta/OG, **og.png regenerated** with the repo's own Playwright script; every app/push mention deleted (`app-band.tsx` gone, push notes → "Alerts come by email.", a test now fails on `push|iPhone|Android|COMING SOON` on the home page); new `lib/check/cells.ts` gating by city × trade from `verdict-25mi.json` — **32 live / 34 limited / 124 waitlist of 190**, Atlanta exterior forced to limited per my override, waitlist cells show the waitlist card alone with **no trial CTA in either language**; marketed trades first at sign-up with a composite "Pressure washing" chip behind "More trades"; unticked consent box with version + timestamp in `app_metadata`, revocable in Settings, plus privacy and terms paragraphs; "where to hang and flyer this week"; lists + hanger on both plan cards and the wrong lock line fixed; share previews for `/check`, `/local`, `/for`; the Spanish CTA bug; `/for/lawn-care` no longer promises tall-grass records everywhere.

**Trial: 30 days via `TRIAL_DAYS=30` + migration `0038`** (the only free number). The migration has no extension block and touches **zero** existing rows; `tests/ops/migration-0038.test.ts` snapshots every `trial_ends_at` on PGlite before and after and asserts equality. **The migration alone was not enough**: the app would have cut running 60-day trials back on any `/app`/Settings/Checkout load and Stripe would have charged a month early, so new `TRIAL_MAX_DAYS=60` makes the cut-back and the Stripe cap measure against 60. **Drop `TRIAL_MAX_DAYS` after late Jan 2027.**

Bonus, measured: passing the trade list to the waitlist card from the server took `/check` from **~5.0 MB to 1.04 MB** of JavaScript — FIXLIST row 26 (Phase B) effectively done.

Flagged by the worker, decide in review:
- **`tests/i18n/fixtures/english-r18.json` was regenerated** with `WRITE_ENGLISH_BASELINE=1`: 28 keys changed, none added or removed; stale `INTENDED`/`R19_INTENDED` patch maps are now empty. This is the one place regression protection was replaced rather than extended — **check this first.**
- `tests/review-r18-trial-2/hour-table.test.ts` lost its migration-0028 fixture comparison (0038 extends nobody, so there is no migration side to agree with). App-side invariants kept on a TRIAL_DAYS-relative grid; 0028 still runs in `tests/ops/migration-0028.test.ts`.
- **Honest coverage is honest only where we measured.** The gate steps a cell down only for the 10 trades r22 measured; the other 31 (roofing, HVAC, auto glass…) keep the old served-ZIP rule, so a roofer in Dallas still sees a trial CTA. The worker would not downgrade 31 trades on no data, and nor would I — but either measure them or state the limit.
- Row 17 (CAN-SPAM) **deliberately untouched** so `r23-email` merges clean: it lives in the three email files plus `app/api/cron/lifecycle/route.ts`. **Fable must land it after the merge.**
- The worker's first `replay:rules` ran without arguments and rewrote `gates/r19/logs/RULES-replay.txt` and `gates/r19/data/rules-after.jsonl` with byte-identical content (md5s re-verified; only mtimes moved).

## Merge order Fable should use
1. Independent review of **each branch separately** — fresh agent, never a fork, attacker-framed. Start with the two rebaselined test fixtures above.
2. Fix findings, then merge `r23-phasea` then `r23-email` into one branch from `origin/main` (they were kept file-disjoint; the only overlap is that the email must use the same "can act on it" sort as FIXLIST row 23, which is Phase B and not yet built).
3. Land row 17 (CAN-SPAM) after the merge.
4. Six-level bug bash (`anthropic-skills:bug-bash`) on the integrated branch.
5. One PR → owner merges. Migration **0038** is an owner action: it runs with the deploy.

## Owner actions outstanding (unchanged)
Probes in LAUNCH.md "Round 20/21 order" · the new "Round 23 order" block · migration **0037** on/after **2026-12-02** · migration **0038** with the Phase A deploy · 7 phone probes as a new member in Atlanta/Austin/Charlotte/Raleigh · a real-inbox test of the new email (nothing was sent through Resend) · the privacy read + lawyer sign-off · the live Stripe/trial read · **the free-tier decision** (see OPEN DECISION at the top).

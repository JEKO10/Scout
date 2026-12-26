# Day 78: Od trenda do objave i predlozi prvih rečenica (flag isključen)

**Status:** gotovo, uz pregled u pregledaču koji čeka tebe
**Commit:** f51a2f6 na grani autopilot
**Reviewer:** PASS u prvoj rundi, sa osam manjih primedbi. Sve su sređene, osim jednog neobaveznog predloga (vidi Rizike). Te dopune reviewer nije ponovo gledao; pokrivene su proverama ispod.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa.

## Šta je urađeno

Sve je iza `HOOK_GENERATOR_ENABLED`, podrazumevano isključeno. Dok je isključeno, Content Studio radi kao do sada.

**1. Dugme „Suggest openings“ u Content Studiju.** Za temu koju korisnik upiše, ili za trend koji je Scout već našao, daje najviše šest prvih rečenica. Svaka je drugačijeg tipa (pitanje, problem, pouka, stav, suprotno uobičajenom savetu, lično iskustvo) i uz nju piše o čemu bi objava bila.

**2. Od trenda do objave.** Postojeći link „Create content from this trend“ vodi u Studio, gde sada mogu da se traže prve rečenice za taj trend. Kad trend slabi ili nema dovoljno podataka, Studio to kaže. Ako su objave iza trenda uklonjene, dugme je isključeno.

**3. Pravila odlučuju šta se prikazuje.** Izbacuju se mamci za klik, fraze koje zvuče kao AI, predugačke i skoro iste rečenice. Broj ili tvrdnja koju Scout ne može da potvrdi ostaje, uz napomenu „Check first“.

**4. Izabrana rečenica ostaje uz nacrt.** AI dobija nalog da objava počne baš njom, i kad se nacrt kasnije piše ponovo ili kopira.

**Koji podaci se koriste:** samo sačuvani trend (naziv, trenutni status, opis, česti pojmovi, objašnjenje). Istorija trendova i obrasci sa tuđih naloga ne ulaze u upit.

## Promenjeni fajlovi

- Novo: `lib/content/hooks.ts`, `services/content/hooks.ts`, `tests/day78.test.ts`
- Studio: `services/content/studio.ts`, `actions/content.ts`, `app/studio/page.tsx`, `components/content/CreateContent.tsx`, `lib/content/types.ts`, `app/globals.css`
- Provere kvaliteta (samo izvezene postojeće funkcije): `lib/quality/checks.ts`, `services/quality/gate.ts`
- Ostalo: `lib/features.ts`, `lib/analytics/events.ts`, `scripts/ops/check-deploy-config.ts`, `docs/cost-model.md`, `docs/release-runbook.md`
- Testovi: `tests/day72.test.ts` (trošak), `tests/day76.test.ts` (ovlašćenja), `tests/helpers/mocks.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1177/1177, od toga 13 novih |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `HOOK_GENERATOR_ENABLED`: opciona, ostaje isključena dok ne odlučiš. Upisana je u `docs/release-runbook.md`.

## Otvorena pitanja za vlasnika

1. **Pogledaj Studio lokalno** sa `HOOK_GENERATOR_ENABLED=true`, i na 375px: `/studio` sa temom i link sa stranice nekog trenda. Klik na dugme lokalno je pravi, plaćen poziv ako je podešen OpenAI ključ, pa klikni tek uz G3.
2. **Da li uključiti testerima?** Predlog: tek posle kratke provere sa pravim modelom (G3).

## Rizici i ograničenja

- **Kvalitet predloga nije proveren.** Testovi koriste izmišljene odgovore umesto pravog modela.
- Procena troška je oko $0.02 po kliku, iz budžeta za pisanje, a rezerviše se do $0.08. Izlaz modela je procenjen, nije meren.
- Scout ne proverava da li je AI zaista počeo izabranom rečenicom. Ako je preformuliše, korisnik to vidi tek u nacrtu. Reviewer je predložio upozorenje; nije dodato.
- Mamci za klik se prepoznaju samo na engleskom.
- Sama stranica trenda nije menjana, jer guard ne prima putanje sa uglastim zagradama (`app/trends/[id]/page.tsx`).

## Sledeće

Sve stavke bez gate-a u Track A i B su gotove. Day 66c i 66d čekaju G1. Sledeće je P1 iz parking lota: istraživanje o Instagramu, samo dokument.

# Day 84: Paket za beta testere

**Status:** gotovo
**Commit:** 3502336 na grani autopilot
**Reviewer:** PASS u drugoj rundi. U prvoj je našao 11 netačnih ili nepreciznih rečenica; sve su ispravljene.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Kod aplikacije nije menjan i nikome ništa nije poslato.

## Šta je urađeno

U `docs/beta/` je sve što šalješ testerima, na engleskom, i uputstvo za tebe na srpskom:

- **`README.md`**: kad se šta šalje, šta mora da bude gotovo pre prve pozivnice, šta upisuješ u zagrade, i koji tekst menjaš ako promeniš prekidač.
- **`invitation.md`**: kratka poruka za X DM i email sa koracima za prijavu. Kaže testeru i šta o njemu vidiš.
- **`guide.md`**: prvih 10 minuta, istim redom kao onboarding, do prvog poslatog odgovora.
- **`known-limitations.md`**: šta je isključeno i zašto, limiti i na šta da paze.
- **`feedback-form.md`**: sedam pitanja, uključujući šta bi platili, šta bi im nedostajalo i šta ih je zbunilo.
- **`check-ins.md`**: poruke za dan 1, 3 i 7, prema tome gde je tester stao.

Usput je ispravljena ista greška u `docs/flags.md`, `docs/launch-checklist.md` i odluci C3: `SCOUT_TEST_MODE` ograničava na jedno istovremeno samo **automatska** skeniranja, ne i ručna.

## Promenjeni fajlovi

- Novo: šest fajlova u `docs/beta/`, `tests/day84.test.ts`, `docs/reports/day-84.md`
- Izmenjeno: `docs/flags.md`, `docs/launch-checklist.md`, `docs/owner-decisions.md` (BP4 i C3), `docs/autopilot/STATE.md`, `docs/roadmap.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, uz pregled i pre commita | 1260/1260, oba puta |
| `npx tsc --noEmit` | bez grešaka, ponovljeno pre commita |
| `npx eslint .` | bez grešaka, ponovljeno pre commita |
| `guard.ts build` | uspešan, pre ispravki u dokumentima i testu |
| `drizzle-kit check` | nije pokretan: šema nije menjana |

Novi test pada ako dugme iz vodiča više ne postoji u kodu, ako se promene limiti plana Starter ili ako pozivnica, vodič, pitanja ili poruke pomenu nešto isključeno.

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo.

## Otvorena pitanja za vlasnika

- **BP4 (novo): kako tester prvi put ulazi?** Nalog praviš ti, a runbook ne kaže kako tester dobija lozinku. Pozivnica ga šalje na „Forgot your password?“. Probaj to uz AP8, pre prve pozivnice.

## Rizici i ograničenja

- Prijava preko „Forgot your password?“ nije isprobana.
- „10 minuta“ je procena na osnovu tekstova u aplikaciji. Niko još nije prošao ceo put sa pravim nalogom.
- Tekstovi važe za prekidače preporučene u `docs/flags.md`. Šta je zaista uključeno u Vercelu, odavde se ne vidi.
- Aplikacija na dva mesta predlaže 10–20 naloga (`lib/onboarding/firstRun.ts`, `components/watchlist/WatchlistList.tsx`), a Starter skenira najviše 8. Ograničenja to objašnjavaju testerima, ali tekst u aplikaciji nije menjan jer je ova stavka samo za dokumente.

## Sledeće

Day 85: pristupačnost glavnog toka.

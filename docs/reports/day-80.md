# Day 80: Jačanje testova

**Status:** gotovo
**Commit:** 2901d7c na grani autopilot
**Reviewer:** PASS (posle 1 runde), sa šest manjih primedbi. Sve su ispravljene osim jedne, koja je rešena sužavanjem opisa testa (akcije za founding plan, vidi rizike). Te ispravke reviewer nije ponovo gledao; pokrivene su proverama ispod.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Menjani su samo testovi i njihov README, ne i kod aplikacije.

## Šta je urađeno

### Kako su traženi krhki testovi

Dodata su dva prekidača, podrazumevano isključena:

- `SCOUT_TEST_ROW_ORDER=reversed`: baza vraća redove obrnuto kad upit ne traži redosled.
- `SCOUT_TEST_CLOCK=<datum>`: svaki test fajl počinje u zadatom trenutku, i u JavaScriptu i u bazi.

Ceo skup je pokrenut sa njima u 00:20 UTC na Novu godinu i u noći kad se sat vraća unazad.

### Pronađeno i ispravljeno

| Problem | Gde | Kako je nađen |
|---|---|---|
| Test se oslanjao na redosled redova | `day471` | Pao je sa obrnutim redosledom |
| Tihi sati od jednog sata: test pada ako sat otkuca usred njega | `notifications` | Čitanjem koda, pad nije izazvan |
| „Sledeća ponoć“ računata kao 24 sata, pogrešno kad se sat vraća | `day49` | Čitanjem koda, pad nije izazvan |
| Test fajl koji počne pred ponoć UTC može da završi u drugom danu | svi fajlovi sa bazom | Čitanjem koda; fajl sada čeka novi dan |
| Brojač dnevne AI potrošnje ostajao je u bazi posle testova | `calendar`, `day66b2`, `day74` i `feedback` nisu pamtili početno stanje | Novom proverom ostataka |
| Po jedna beta dozvola ostajala je posle svakog pokretanja | `day74` | Istom proverom |

Da se ne ponovi: `isolation.test.ts` odbija nov test fajl koji ne pamti brojače, a `zLeftovers.test.ts` se izvršava poslednji i pada ako je u bilo kojoj tabeli ostao red.

### Jednokratno brisanje iz lokalne baze `scout_test`

Obrisana su 34 reda koja su ostavile ranije greške u testovima:

- 29 iz `beta_grants`: `grantedBy = 'test'` i adresa oblika `test-…@example.test`
- 5 iz `ai_daily_spend`: dani 2026-12-24, 2026-12-25, 2026-12-26, 2027-01-01 i 2027-10-30 (poslednja dva su od pomerenog sata)

Namerni redovi iz `tests/tools/local-canary.sql` nisu dirani.

### Novi testovi ponašanja (`tests/day80.test.ts`)

- `startLeadReplyAction` i `leadOpenedAction`: uspeh i nepostojeći ili neispravan id; za prvu i ponavljanje i uklonjena objava. Tuđ lead ovde nije posebno proveren.
- 28 akcija dok je njihov prekidač isključen: odbijaju sa očekivanom porukom, ne menjaju podatke i ništa ne plaćaju. Izuzetak je `leadOpenedAction`, koja ne vraća poruku. Brisanje i dalje radi.
- „Save“ i „Reply on X“ beleže prvu korisnu preporuku jednom, bez teksta odgovora.

## Promenjeni fajlovi

- Novo: `tests/day80.test.ts`, `tests/zLeftovers.test.ts`, `tests/setup/rowOrder.ts`, `tests/setup/clock.ts`, `tests/helpers/rows.ts`
- Izmenjeno: `tests/README.md`, `tests/helpers/db.ts`, `tests/setup/env.ts`, i testovi `calendar`, `day471`, `day49`, `day66b2`, `day74`, `day76`, `feedback`, `isolation`, `notifications`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, tri puta zaredom na konačnom kodu | 1235/1235, 1235/1235, 1235/1235 |
| Nestabilni testovi | nijedan u ta tri pokretanja |
| Ceo skup, obrnuti redovi, noć kad se sat vraća (2027-10-30 22:30 UTC) | 1235/1235 na konačnim testovima |
| Ceo skup, obrnuti redovi, Nova godina (2027-01-01 00:20 UTC) | 1232/1232, pre poslednjih izmena testova |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan, pre poslednjih izmena testova; kod aplikacije se nije menjao |
| `drizzle-kit check` | nije pokretan, šema nije menjana |

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa. Dva nova prekidača važe samo za testove i ne idu u Vercel.

## Otvorena pitanja za vlasnika

Nema novih. Nijedan deo nije preskočen zbog putanja sa uglastim zagradama.

## Rizici i ograničenja

- Prekidač za redosled ne vidi upite sa `limit` bez `order by`, ni jednake vrednosti unutar `order by`. Tri takva upita u testovima proverena su ručno i nisu problem.
- Ako se `npm test` prekine na pola, `zLeftovers` će sledeći put pasti dok se ti redovi ne obrišu. Uputstvo je u `tests/README.md`.
- Akcije za founding plan nisu u novom testu za isključene prekidače. Founding plan imaju `day67` i `day75`.
- Tri uspešna pokretanja ne dokazuju da nestabilnih testova nema, samo da se nisu pojavili.

## Sledeće

Day 81: priprema za objavu (runbook, `docs/flags.md`, `docs/merge-plan.md`, provera konfiguracije).

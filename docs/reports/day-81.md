# Day 81: Priprema za objavu

**Status:** gotovo
**Commit:** 852b77b na grani autopilot
**Reviewer:** PASS (posle 1 runde), sa sedam manjih primedbi. Sve su ispravljene; te ispravke reviewer nije ponovo gledao.

Produkcija nije dirana. Ništa nije spojeno u `master`. Provera konfiguracije je pokretana samo sa izmišljenim vrednostima. Kod aplikacije nije menjan.

## Šta je urađeno

- **`docs/flags.md`** (novo): svih 29 prekidača, šta rade, da li klik košta i preporuka za prva 2–3 testera.
- **`docs/merge-plan.md`** (novo): šta donosi spajanje, rizici i tačne komande. Spajanje je bez konflikata dok na `master` ništa ne dodaš.
- **`docs/release-runbook.md`**: nove promenljive po danima, spisak izmena bez prekidača, dopunjene provere posle objave.
- **`check-deploy-config.ts`**: ranije nije pominjao devet prekidača. Sada za svaki koji ti biraš piše stanje i preporuku, a upozorava i na vrednosti kao `TRUE`, koje Scout čita kao isključeno. Nijedan od njih ne zaustavlja deploy; ono što ga je zaustavljalo i dalje ga zaustavlja.
- **`tests/day81.test.ts`** (novo): pada ako se nov prekidač ne upiše u dokument i u proveru, ili ako se nova migracija ne upiše u runbook.

### Pronađeno usput

1. **Preview deploy možda koristi produkcionu bazu.** Grana `autopilot` je na GitHub-u, a Vercel podrazumevano pravi Preview za svaku granu. Scout ne razlikuje Preview od produkcije. Podešavanje u Vercelu nisam mogao da vidim.
2. **Vraćanje na verziju iz produkcije ponovo uključuje Lead Scout** i poređenje naloga, jer taj kod ne zna za njihove prekidače.
3. Runbook je tražio običan `npx next build`, koji sa produkcionim `.env` odbija bazu. Zamenjen je komandom iz guarda.

## Promenjeni fajlovi

- Novo: `docs/flags.md`, `docs/merge-plan.md`, `tests/day81.test.ts`
- Izmenjeno: `docs/release-runbook.md`, `scripts/ops/check-deploy-config.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, pre review-a i na konačnom stanju | 1240/1240, oba puta |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan, pre ispravki posle review-a (tekstovi, jedna poruka u skripti i komentar u testu) |
| `drizzle-kit check` | bez grešaka; šema nije menjana |

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo. Sve što čeka od ranije sada je na jednom mestu: `docs/release-runbook.md`, odeljci 1 i 3.

## Otvorena pitanja za vlasnika

1. **Pogledaj u Vercelu odmah:** da li postoje Preview deployi grane `autopilot` i da li Preview ima produkcioni `DATABASE_URL`? Ako ima, ukloni ga iz Preview okruženja.
2. **Da li prihvataš preporuke iz `docs/flags.md`?** Predlog je da za prve testere bude uključeno: prvi koraci, provera nacrta, brži Home, nedeljni pregled, keš naloga i `SCOUT_TEST_MODE`.

## Rizici i ograničenja

- Stanje produkcije (commit, 46 migracija, promenljive) je poslednje zabeleženo, nije ponovo provereno.
- Test nalazi samo prekidače koji se porede sa `"true"`. Danas su svi takvi.
- Koraci za spajanje nisu isprobani, samo je provereno da `autopilot` direktno nastavlja `master`.
- Brojevi commita u `docs/merge-plan.md` su sa kraja Day 80. Komande za sveže brojeve su pored njih.

## Sledeće

Day 82: paket odluka za vlasnika (`docs/owner-decisions.md`).

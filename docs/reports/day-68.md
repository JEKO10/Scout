# Day 68: Od onboarding-a do prve koristi

**Status:** gotovo
**Commit:** 971f163 na grani autopilot
**Reviewer:** PASS (iz prve; zatim je ispravljeno 5 primedbi i ponovljen pregled, opet PASS)

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa. **U pregledaču ništa nije provereno**, pa ni na 375px.

Prethodni ciklus je prekinut usred ove stavke. Ovaj ciklus je nastavio taj rad, proverio ga i završio.

## Šta je urađeno

**1. Lista prvih koraka na Home** (iza `FIRST_RUN_GUIDE_ENABLED`, podrazumevano isključeno)
- Koraci: Scout Brain → watchlist → prvi scan → prvi odobren odgovor. Samo trenutni korak ima dugme.
- Stanje se čita iz postojećih podataka, pa nema šta da se usklađuje.
- Poslednji korak vodi na napisan odgovor, zatim na razgovor, zatim na Opportunities. Nikad ne vodi na karticu koju Scout ne preporučuje.
- Lista nestaje posle prvog odobrenog odgovora i ne vraća se. Kopiran odgovor i odgovor otvoren na X-u se takođe računaju.

**2. Primer misije** (isti flag)
- Prikazuje se na Home i na poslednjem ekranu onboarding-a dok se prvi scan ne završi.
- Svaka stavka nosi oznaku „Sample“, uz napomenu da su ljudi i objave izmišljeni. Nema dugmadi ni linkova, i ništa se ne čuva u bazi.

**3. Prazna stanja** (bez flaga)
- Opportunities i Overview sada razlikuju: nema watchlist-e, nema scan-a, scan traje, scan nije uspeo, objave nisu ocenjene (sa razlogom), nema dovoljno dobrih objava.
- Ranije je posle neuspelog ili neocenjenog scan-a pisalo da nema novih objava, što nije bilo tačno.
- Saved i Replied imaju svoj tekst. Prazna watchlist-a vodi na predložene naloge.

**4. Vreme do prve korisne preporuke**
- Novi događaj `first_useful_recommendation` beleži se jednom po nalogu: kad korisnik sačuva razgovor, ili odobri, kopira ili otvori na X-u odgovor. Ne sadrži tekst.
- Interni pregled bete prikazuje medijanu, koliko je testera stiglo dotle i vreme po testeru.
- Ko je do toga stigao pre prihvatanja pozivnice, piše „before joining“ i ne ulazi u računicu.

## Promenjeni fajlovi

- Novo: `components/onboarding/FirstRunChecklist.tsx`, `components/onboarding/SampleMission.tsx`, `db/queries/firstRun.ts`, `lib/onboarding/firstRun.ts`, `lib/onboarding/sampleMission.ts`, `lib/opportunities/feedEmpty.ts`, `services/onboarding/firstRun.ts`, `tests/day68.test.ts`
- Stranice i prikaz: `app/dashboard/page.tsx`, `app/dashboard/overview/page.tsx`, `app/onboarding/page.tsx`, `app/opportunities/page.tsx`, `app/watchlist/page.tsx`, `app/globals.css`, `components/inbox/DailyBriefing.tsx`, `components/beta/BetaOverview.tsx`
- Logika: `actions/opportunities.ts`, `actions/replyIntents.ts`, `db/queries/betaOverview.ts`, `lib/analytics/events.ts`, `lib/beta/overview.ts`, `lib/features.ts`, `services/briefing/dailyBriefing.ts`, `services/inbox/inbox.ts`
- Ostalo: `docs/release-runbook.md`, `tests/day66.test.ts` (samo novo obavezno polje u test podacima)

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` pre pregleda (lokalni `scout_test`) | 994/994 |
| `npm test` pre commit-a, posle ispravki | 995/995 |
| `tests/day68.test.ts` | 12/12 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` (konačan kod) | uspešan |
| `drizzle-kit check` | uspešan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- Nova opciona promenljiva: `FIRST_RUN_GUIDE_ENABLED` (podrazumevano isključena). Ne pravi troškove, pa može da bude `true` u beti posle pregleda u pregledaču. Upisana je u `docs/release-runbook.md`.

## Otvorena pitanja za vlasnika

1. **Pregled u pregledaču:** lokalno uključiti `FIRST_RUN_GUIDE_ENABLED=true` i pogledati Home i poslednji ekran onboarding-a, i na 375px.
2. **Uključivanje u beti:** da li lista i primer misije treba da budu uključeni za prve testere? Predlog je da.

## Rizici i ograničenja

- Pre prvog scan-a, ako na Home već postoji nešto za pregled, dugme „Run Scout“ može da se pojavi dvaput: u listi i u praznoj Engage traci.
- Ako je ocenjivanje preskočeno, a scan nije našao nijednu objavu, tekst ipak kaže da objave iz scan-a još nisu ocenjene. To je redak slučaj.
- Beleženje događaja u dve server akcije (Save u Opportunities i „Reply on X“) testovi proveravaju samo čitanjem izvornog koda. Isti događaj sa Home je testiran u bazi.
- Vreme do prve koristi se prikazuje samo za beta testere. Meri se od prihvatanja pozivnice.
- Događaj se beleži od ove verzije. Ranija korišćenja se ne vide.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 69: Content Quality Gate.

# Day 91: Koliko dugo Scout čeka na OpenAI (B8)

**Status:** gotovo
**Commit:** ce8269f na grani autopilot
**Reviewer:** PASS (u prvoj rundi), uz jednu srednju i pet sitnih primedbi. Srednja i tri sitne su rešene posle pregleda, i te izmene reviewer nije ponovo gledao. Dve sitne su ostavljene (dole).

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u.

## Šta je urađeno

**Kraće čekanje.** Jedan pokušaj sada traje najviše **80 sekundi**, a pravljenje Braina **140**. Do sada je bilo 10 minuta, duže nego što Vercel dozvoljava. Posle isteka Scout pokuša još jednom, kao i ranije.

140 za Brain je moj izbor, jer si tražio samo „duže“: dva pokušaja (280 s) tako staju u 5 minuta.

**Da bi oba pokušaja stala u ono što ih okružuje**, promenjeno je i ovo:

| Šta | Bilo | Sada |
|---|---|---|
| Zaključavanje dok AI menja tekst na Home | 120 s | 180 s |
| Zaključavanje dok se piše objašnjenje trenda (našao reviewer) | 90 s | 180 s |
| Trajanje zahteva na onboardingu i `/dashboard/overview`, gde se pravi Brain | podrazumevano u Vercelu | 300 s |

Sa starim zaključavanjem drugi klik je mogao da pokrene još jedan plaćen poziv za isti tekst dok prvi još traje. Loša strana: ako se zahtev sruši, novi pokušaj na istom tekstu čeka do 3 minuta.

Upozorenje na istek vremena (B3) sada može da se pošalje i u produkciji, jer Scout odustaje pre Vercela.

## Promenjeni fajlovi

- Kod: `lib/ai/client.ts`, `services/ai/lease.ts`, `services/scout-brain/analyzeUser.ts`, `services/scout-brain/buildColdStartBrain.ts`, `services/trends/insight.ts`, `app/onboarding/page.tsx`, `app/dashboard/overview/page.tsx`
- Testovi: `tests/day91.test.ts` (novo, 7 testova)
- Dokumenti: `docs/cost-model.md`, `docs/release-runbook.md`, `docs/owner-decisions.md`, `docs/roadmap.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` pre pregleda | 1305/1305 |
| `npm test` pre commita, na konačnom kodu | 1306/1306 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan, na konačnom kodu |
| `drizzle-kit check` | nije pokretan, šema nije menjana |

U testovima OpenAI nikad ne odgovori, pa se vidi da pokušaj zaista prekida Scout, sa pravim brojem sekundi (test ih skraćuje da ne bi čekao).

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema novih migracija, env promenljivih ni prekidača.
- **Vercel, trajanje zahteva:** plan mora da dozvoli 300 sekundi, a podrazumevana vrednost projekta treba da bude bar 180. Dodato u `docs/release-runbook.md`, odeljak 3.

## Otvorena pitanja za vlasnika

Nema novih. Kad budeš gledao Vercel konzolu (AP6), pogledaj i trajanje zahteva.

## Rizici i ograničenja

- **80 i 140 nisu potvrđeni pravim pozivima.** Izmereno je samo ocenjivanje, 15 do 35 sekundi. Potvrdi ih posle probe (B1). Prvo gledaj nedeljni plan, a provere kupaca kad se uključe: njihovi odgovori smeju da budu najduži.
- **Prekratko čekanje košta.** Odgovor koji bi stigao kasnije odbacuje se, ostaje uračunat u limit po najvećoj ceni i traži se još jednom.
- **Celo skeniranje** dok OpenAI ne odgovara može da traje duže od 5 minuta, pa ga Vercel tada i dalje može prekinuti.
- Ostavljeno iz pregleda: red B8 u `docs/owner-decisions.md` još opisuje staro stanje, kao i ostali završeni redovi (vrh dokumenta kaže da je urađeno). Test da samo Brain traži drugo vreme gleda tekst koda, pa je podsetnik, a ne dokaz.

## Sledeće

Nema više stavki koje autopilot može da radi bez tebe, pa je status **BLOCKED**. Najviše otključava **G1**. Ako prihvatiš **A19** jednim redom u „Owner notes“, autopilot ima još jednu malu stavku.

# Day 82: Paket odluka za vlasnika

**Status:** gotovo
**Commit:** bd81927 na grani autopilot
**Reviewer:** PASS u drugoj rundi. Prva je bila NEEDS_WORK sa 12 primedbi; sve su ispravljene. Šest manjih primedbi iz druge runde takođe je ispravljeno, ali reviewer te ispravke nije ponovo gledao.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Menjani su samo dokumenti.

## Šta je urađeno

- **`docs/owner-decisions.md`** (novo): sva otvorena pitanja iz STATE.md i izveštaja, po roku: pre deploya, pre prvih testera, pre javnog lansiranja, kasnije. Uz svako stoji preporuka sa razlogom i šta se dešava ako ne odgovoriš. Provere u konzolama i pregledaču su odvojene od odluka.
- **Odgovor može u jednom redu** u STATE.md, uz navedene izuzetke. Time se ne odobrava nijedan gate.
- **STATE.md**: odeljak „Waiting on owner“ sada je link ka tom dokumentu i pet najvažnijih stavki.
- **`docs/release-runbook.md`**: dodato da provera obrisanih objava kod X-a zadržava deploy.

### Pronađeno usput

1. **Pregled u pregledaču nije besplatan.** Većina stranica traži završen onboarding, a on pravi plaćene pozive (po proceni oko $0.10–0.20). Zato G3 treba rešiti pre pregleda. Potrebna je i razvojna grana za Neon Auth.
2. **Provera obrisanih objava kod X-a** je ranije zabeležena kao uslov za objavu, ali to nije pisalo u dokumentima za objavu.

### Gde se preporuka razlikuje od izveštaja

- Internet za autopilot (P1): izveštaj je predlagao da se dozvoli, ovde piše „ne sada“, jer nije hitno ako se Instagram ne pravi.
- Beleženje cene po zadatku (P4, korak B): izveštaj nije imao predlog, ovde piše „ne pre bete“.
- Rokovi od 14 i 30 dana, budžet od $10 i izbor zaštita iz Day 66b2 su moji predlozi, ne podaci iz izveštaja.

## Promenjeni fajlovi

- Novo: `docs/owner-decisions.md`, `docs/reports/day-82.md`
- Izmenjeno: `docs/release-runbook.md`, `docs/autopilot/STATE.md`, `docs/roadmap.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, uz prvi pregled i pre commita | 1240/1240, oba puta |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan; kod aplikacije nije menjan |
| `drizzle-kit check` | bez grešaka; šema nije menjana |

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo.

## Otvorena pitanja za vlasnika

Sva su u `docs/owner-decisions.md`. Danas uradi dve provere: AP1 (baza u Vercel Preview okruženju) i AP2 (skener tajni).

## Rizici i ograničenja

- Procena od 20 minuta važi za čitanje i odluke. Pravni podaci, konzole i pregled u pregledaču traju duže.
- Stanje u Vercelu, Neonu, X i OpenAI konzoli nije provereno.
- Da je provera obrisanih objava uslov za objavu, zabeleženo je u beleškama iz ranijih sesija, ne u repozitorijumu. Ako si u međuvremenu odlučio drugačije, upiši to uz A7.

## Sledeće

Autopilot nema više nijednu stavku koju sme sam da uradi. Day 66c i 66d čekaju G1, a P1 čeka pristup internetu ili tvoju odluku (D2).

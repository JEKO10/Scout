# Day 83: QA i demo podaci

**Status:** gotovo
**Commit:** bac311e na grani autopilot
**Reviewer:** PASS u prvoj rundi, sa četiri manje primedbe. Sve četiri su ispravljene posle pregleda; reviewer te ispravke nije ponovo gledao.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Kod aplikacije nije menjan. Rad je nastavljen iz prekinutog ciklusa.

## Šta je urađeno

- **`docs/qa-session.md`**: pregled u pregledaču korak po korak. Priprema, komande, redosled prekidača, šta gledaš na kojoj strani i na koje pitanje iz `docs/owner-decisions.md` to odgovara. Oko 80 minuta, po proceni.
- **`scripts/qa/seed-demo.ts`**: puni lokalnu bazu `scout_qa` izmišljenim nalozima. Aktivan nalog ima oko dve nedelje rada, a nov nalog još nije skenirao. Treći, interni, služi samo da otvori `/dev/runs`. Tvoja prijava može da vidi i isteklu pozivnicu (`--as`).
  - Odbija svaku bazu osim lokalne `scout_qa`, pre povezivanja. Posle povezivanja proverava i ime baze.
  - Ponovno pokretanje menja samo demo redove, a `--reset` ih briše.
  - Prijavu koja već ima svoj nalog ili pozivnicu odbija i ništa ne upisuje.
- **`scripts/qa/dev.ts`**: pokreće dev server na `scout_qa` bez ključeva za OpenAI, X, Slack i Paddle, ma šta pisalo u `.env`. Prekidače uključuje samo u tom procesu.
- **`docs/owner-decisions.md`**: AP9 više ne čeka G3. Pregled ne pravi nijedan plaćen poziv.

## Promenjeni fajlovi

- Novo: `scripts/qa/target.ts`, `scripts/qa/dev.ts`, `scripts/qa/seed-demo.ts`, `scripts/qa/demo.ts`, `scripts/qa/demo-content.ts`, `tests/day83.test.ts`, `docs/qa-session.md`, `docs/reports/day-83.md`
- Izmenjeno: `docs/owner-decisions.md`, `tests/README.md`, `docs/autopilot/STATE.md`, `docs/roadmap.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, uz pregled i pre commita | 1255/1255, oba puta |
| `npx tsc --noEmit` | bez grešaka, ponovljeno pre commita |
| `npx eslint .` | bez grešaka; posle poslednje izmene ponovljeno samo za fajlove ove stavke |
| `guard.ts build` | uspešan, pre poslednjih izmena u dokumentu i testu |
| `drizzle-kit check` | bez grešaka; šema nije menjana |

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo. Skripte iz `scripts/qa/` ne rade nad produkcijom.

## Otvorena pitanja za vlasnika

Nema novih. Za pregled je i dalje potreban AP8 (razvojna grana za Neon Auth).

## Rizici i ograničenja

- **Skripta za podatke i dev server još nisu pokrenuti nad pravom bazom `scout_qa`.** Autopilot to ne sme. Upis je testiran na `scout_test`, a kod komande i servera testirana su odbijanja i okruženje. Nije provereno ni da li `scout_qa` postoji i koje migracije ima.
- Nijedna stranica nije otvorena u pregledaču. Opisi u `docs/qa-session.md` potiču iz koda i testova.
- Pregled ne pokriva prave pozive (G3), Paddle, produkciju ni pravi onboarding do Braina.
- Grana se šalje na GitHub kao rezerva. Dok ne proveriš AP1, ne zna se da li Vercel od nje pravi Preview nad produkcionom bazom.

## Sledeće

Day 84: paket za beta testere (samo dokumenti).

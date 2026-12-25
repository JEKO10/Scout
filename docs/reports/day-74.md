# Day 74: Aktivacija i zadržavanje korisnika

**Status:** gotovo
**Commit:** e136cfa na grani autopilot
**Reviewer:** PASS (u obe runde). Mala ispravka posle druge runde (pauzirani nalozi i ime prepreke) nije ponovo pregledana, ali je prošla testove.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa.

## Šta je urađeno

Prošireni su postojeći podaci o beti na stranici `/dev/runs`. Taj deo vidi samo interni nalog, pa nema novog flaga.

- **Grupe po nedelji dolaska:** koliko se testera vratilo 1, 3. i 7. dana, koliko ih je stiglo do prve korisne preporuke i za koje vreme. Broje se samo testeri kojima je taj dan prošao i koji su tada imali pristup.
- **Koraci aktivacije:** od prihvaćene pozivnice do prve korisne preporuke. Uz svaki korak piše koliko je testera stalo baš tu.
- **Najčešće prepreke:** koliko testera ima koju prepreku i koliko njih se utišalo, to jest nije došlo 3 ili više dana.
- **Po testeru:** dodat je dan poslednje posete.

**Ispravljene greške u starom prikazu:**
- Tester koji plaća, a pozivnica mu je istekla, brojao se kao da više nema pristup.
- Produžena pozivnica brojala se i kao opozvana.
- Tester koji koristi samo teme za pretragu, bez praćenih naloga, imao je prepreku „Watchlist is empty“ iako mu skeniranje radi. Tester koji je sve naloge pauzirao nije je imao. Prepreka se sada zove „Nothing to scan“.

**Privatnost:** ne beleži se ništa novo. Koriste se postojeći zapisi, bez emaila, X naloga i teksta. Tester je prikazan sa prvih 8 znakova ID-ja profila.

## Promenjeni fajlovi

- `lib/beta/overview.ts` (računanje), `db/queries/betaOverview.ts` (kraj pristupa, broj pozivnica, aktivni nalozi i teme), `components/beta/BetaOverview.tsx` (prikaz)
- `tests/day74.test.ts` (novo), `tests/day66.test.ts` (dva nova polja u probnim podacima i novo ime prepreke)

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` (konačan kod) | 1122/1122, od toga 9 novih |
| `npx tsc --noEmit` (konačan kod) | bez grešaka |
| `npx eslint .` (konačan kod) | bez grešaka |
| `guard.ts build` (konačan kod) | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen |

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo.

## Otvorena pitanja za vlasnika

1. **Pregled u pregledaču:** pogledati „Private beta“ na `/dev/runs` internim nalogom, i na 375px. Ne blokira ništa.

## Rizici i ograničenja

- Obrisani nalozi se ne vide, kao ni testeri kojima je pristup istekao pre više od 90 dana. Zato stare nedelje mogu da izgledaju bolje nego što su bile. To piše i na stranici.
- Procenti se prikazuju tek od 10 testera. Sa 2 ili 3 testera brojevi su samo orijentir.
- Dani su po UTC-u, pa poseta oko ponoći može da padne u susedni dan.
- Povratak se računa samo tačno 1, 3. ili 7. dana. Ko dođe 8. dana ne ulazi u „Day 7“.
- Tester kome je pristup opozvan, pa je ponovo pozvan, prelazi u novu nedelju. Produženje pozivnice ne menja nedelju.
- Tester se broji u svim koracima do najdaljeg koji je dostigao, i ako je neki raniji korak kasnije poništio.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 75: nova početna stranica i cene.

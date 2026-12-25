# Day 69: Provera kvaliteta nacrta (Content Quality Gate)

**Status:** gotovo
**Commit:** 7f32205 na grani autopilot
**Reviewer:** PASS (posle 1 runde ispravki; prvi pregled je bio NEEDS_WORK sa 10 primedbi)

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa. **U pregledaču ništa nije provereno**, pa ni na 375px.

## Šta je urađeno

**1. Provera nacrta pravilima** (iza `CONTENT_QUALITY_GATE_ENABLED`, podrazumevano isključeno, bez AI poziva)
- **Dužina:** više od 280 znakova po X-ovom brojanju.
- **AI fraze:** sve što prompt-ovi za pisanje već zabranjuju, i još neke. Fraza koju korisnik zaista koristi u svojim objavama se ne prijavljuje.
- **Ponavljanje:** ista rečenica, isti niz od 5 reči, ili dve skoro iste objave u thread-u.
- **Duplikat:** skoro isto kao drugi nacrt ili odgovor iz poslednjih 30 dana.
- **Nepotkrepljene tvrdnje:** brojevi, lična iskustva, „studies show“ i obećanja kojih nema u profilu ni u objavama korisnika. Priča autora na čiju objavu se odgovara ne važi kao korisnikova.

**2. Gde se vidi**
- Home kartice i editor, odgovori u Opportunities i Content Studio. Proverava se tekst na ekranu, kad korisnik zastane sa kucanjem.
- Samo dužina blokira, i to odobravanje na Home (provera je na serveru). Sve ostalo su napomene.
- Rezultati se ne čuvaju u bazi, a tekst ne ide u logove ni u analitiku.

**3. AI provera na klik** (`CONTENT_QUALITY_AI_CHECK_ENABLED`, isključeno; radi samo uz prvi flag)
- Jedan strukturisan poziv iz budžeta za pisanje. Nalaz koji ne citira nacrt od reči do reči se odbacuje.
- U testovima je simulirana. Kvalitet sa pravim modelom nije proveren (G3).

**4. Jedno brojanje znakova svuda** (bez flaga)
- Studio i Home su spojene emotikone i zastave brojali kao više znakova. Brojač odgovora je premalo brojao pisma sa znacima za samoglasnike, na primer hindi i tajlandski. Oba sada koriste isto, ispravljeno brojanje, kao i provera pre objavljivanja na X-u.

## Promenjeni fajlovi

- Novo: `lib/quality/checks.ts`, `services/quality/gate.ts`, `db/queries/quality.ts`, `app/api/draft-checks/route.ts`, `actions/quality.ts`, `components/quality/DraftChecks.tsx`, `components/quality/DraftChecksSwitch.tsx`, `tests/day69.test.ts`, `tests/helpers/qualityFixtures.ts`
- Prikaz: `components/AppHeader.tsx`, `components/content/DraftEditor.tsx`, `components/inbox/InboxCard.tsx`, `components/inbox/InboxEditor.tsx`, `components/opportunities/ReplyDrafts.tsx`, `app/globals.css`
- Logika: `lib/content/types.ts`, `lib/replies/xIntent.ts`, `lib/features.ts`, `services/content/studio.ts` (samo izvoz funkcija), `services/inbox/inbox.ts`
- Ostalo: `docs/release-runbook.md`, `scripts/ops/check-deploy-config.ts`, `tests/helpers/mocks.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` pre pregleda | 1038 prošlo, 1 palo (redosled flagova u `check-deploy-config.ts`); ispravljeno, taj fajl zatim 15/15 |
| `npm test` pre commit-a, konačan kod | 1050/1050 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` (konačan kod) | uspešan |
| `drizzle-kit check` | uspešan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `CONTENT_QUALITY_GATE_ENABLED`: opciona, bez troškova. Može da bude `true` u beti posle pregleda u pregledaču.
- `CONTENT_QUALITY_AI_CHECK_ENABLED`: ostaje isključena do G3. Provera pre objavljivanja prijavljuje grešku ako je uključena.

## Otvorena pitanja za vlasnika

1. **Pregled u pregledaču:** lokalno uključiti `CONTENT_QUALITY_GATE_ENABLED=true` i pogledati Home, Opportunities i Studio, i na 375px.
2. **Uključivanje u beti:** da li provera treba da bude uključena za prve testere? Predlog je da.
3. **Nalozi sa dužim objavama (X Premium):** kad je provera uključena, tekst preko 280 znakova ne može da se odobri na Home. Editor na Home ga i sada odbija. Da li to važi za sve, ili Premium nalozima treba dozvoliti duže?

## Rizici i ograničenja

- Provera tvrdnji je procena po rečima, ne razumevanje. Biće i lažnih upozorenja i propuštenih tvrdnji, zato samo upozorava.
- AI fraze i lična iskustva se prepoznaju samo na engleskom. Dužina, brojevi i identični tekstovi rade i na drugim jezicima.
- Broj autora u rečenici sa „me“ ili „us“ („The 37% drop surprised me“) dobija upozorenje iako je tačan.
- Provera ne menja tekst i ne traži novu verziju od AI-ja.
- Ako provera ne uspe (nema mreže, greška), ništa se ne prikazuje.
- React komponente nemaju testove; proverene su čitanjem koda, tipovima i build-om.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 70: učenje glasa i stila iz odluka.

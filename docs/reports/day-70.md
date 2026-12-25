# Day 70: Učenje glasa i stila iz odluka

**Status:** gotovo
**Commit:** e519a59 na grani autopilot
**Reviewer:** PASS (posle 2 runde). Ispravke posle druge runde nisu ponovo pregledane, ali jesu testirane.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa. **U pregledaču ništa nije provereno.** Kako pravi model prati naučeno nije mereno (G3).

## Šta je urađeno

Scout je od Day 50 već učio teme i nekoliko navika iz izmena. Sve novo je iza `STYLE_LEARNING_ENABLED`, podrazumevano isključeno.

**1. Uči iz sve tri vrste odluka na Home**
- **Izmena:** nove navike su bez dugih crta, sa skraćenicama ili bez njih, prelomi redova, početak malim slovom, bez tačke na kraju, dodavanje pitanja i duži nacrti.
- **Odobravanje:** ono što korisnik ostavi kako jeste govori protiv navike.
- **Odbijanje:** računa se samo uz razlog „Wrong tone“, i samo potvrđuje naviku koja se već vidi u izmenama.

**2. Čuvaju se samo nazivi**
- U zapis odluke idu nazivi iz zatvorene liste, na primer `removed_em_dash`. Nema teksta nacrta ni tuđe objave.

**3. AI izmene se ne pripisuju korisniku**
- Kad korisnik prihvati AI verziju na Home, ili AI prepravi pripremljenu objavu u Studiju, poredi se sa tom verzijom. Isto važi za učenje iz odgovora.
- Za to se AI verzija iz Studija čuva u postojećoj tabeli verzija (`inbox_revisions`).

**4. Naučeno važi i za odgovore**
- Navike sa Home sada ulaze i u prompt za odgovore. Korisnikova pravila, uklonjene navike i navike iz samih odgovora imaju prednost.
- Nove navike se vide u Settings i mogu da se isprave ili uklone kao i ranije.

**5. Offline provera učenja** (`lib/evals/style/harness.ts`)
- 11 izmišljenih korisnika prolazi kroz pravi kod za učenje, bez baze i AI poziva.
- Otkrila je grešku u pragu: dokazi blede od prvog trenutka, pa tri izmene nikad nisu dostizale prag 3. Uz uključen flag tri skorašnje izmene su dovoljne.

| Na 11 izmišljenih korisnika | Pravila Day 50 | Day 70 |
|---|---|---|
| Tačnost naučenog | 0,40 | 1,00 |
| Naučeno od očekivanog | 0,18 | 1,00 |

Ovo **nije** mera kvaliteta kod pravih korisnika: primere sam pisao uz pravila, a neke očekivane navike u Day 50 nisu ni postojale. Provera služi da se vidi ako se učenje pokvari.

## Promenjeni fajlovi

- Novo: `lib/inbox/style.ts`, `lib/evals/style/harness.ts`, `tests/day70.test.ts`, `tests/helpers/styleFixtures.ts`
- Učenje: `lib/inbox/learning.ts`, `lib/inbox/types.ts`, `lib/personalization/explicit.ts`, `services/personalization/personalization.ts`, `services/memory/buildUserMemory.ts`, `services/memory/editPatterns.ts`
- Odluke i odgovori: `services/inbox/inbox.ts`, `services/content/studio.ts`, `services/replies/buildReplyContext.ts`, `services/replies/generateReply.ts`
- Baza: `db/queries/inbox.ts`, `db/queries/memory.ts`, `db/schema.ts` (samo TypeScript tip postojeće jsonb kolone)
- Ostalo: `lib/features.ts`, `app/privacy/page.tsx`, `docs/release-runbook.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera (konačan kod) | Rezultat |
|---|---|
| `npm test` | 1068/1068 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | uspešan |
| QA u pregledaču | nije rađen |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `STYLE_LEARNING_ENABLED`: opciona, bez novih AI poziva. Menja prompt za odgovore i objave, pa je predlog da ostane isključena dok se ne proveri sa pravim modelom.

## Otvorena pitanja za vlasnika

1. **Uključivanje:** da li da se `STYLE_LEARNING_ENABLED` uključi tek posle kratke provere sa pravim modelom (G3)? Predlog je da.
2. **Politika privatnosti:** rečenica o učenju je dopunjena (šta je ostavljeno neizmenjeno i osobine odbijenih nacrta). Treba je pogledati uz ostale pravne tekstove (Day 66c).

## Rizici i ograničenja

- **Važi i dok je flag isključen:**
  - Kad ima više naučenih navika nego što staje u prompt, ispadaju najslabije navike, a ne teme koje treba izbegavati.
  - Dopunjen je tekst politike privatnosti.
- **Ne uči se iz:**
  - objava koje korisnik sam napiše u Studiju
  - slobodnih zahteva AI-ju („izbaci emoji“)
  - ručnih izmena pre prihvatanja AI verzije
- **Moguće pogrešno pripisivanje:**
  - Prihvatanje predloga iz Review u Studiju i dalje se računa kao korisnikova izmena.
  - Ako se AI verzija napravi na Home, pa se objava prepravi u Studiju, a prva prihvati tek posle, poredi se sa pogrešnom verzijom.
- Izmene u Opportunities i dalje uče samo starije navike (Day 13).
- Hedging, uvodne fraze i skraćenice prepoznaju se samo na engleskom.
- Navike iz objava i odgovora se na Home ne razdvajaju.
- Pragovi za teme i dalje imaju isti problem sa bleđenjem: tri odobravanja nisu dovoljna, treba četvrto. Nije menjano jer nije deo ove stavke.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 71: brzina Approval Inbox-a.

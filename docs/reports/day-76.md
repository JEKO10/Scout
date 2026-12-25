# Day 76: Bezbednost i produkcioni QA (lokalno)

**Status:** gotovo, uz dve provere koje čekaju tebe: skener tajni i mala zakrpa (pitanja 1 i 2)
**Commit:** 1b6c790 na grani autopilot
**Reviewer:** prva runda NEEDS_WORK (dve ozbiljne primedbe, obe na testove i dokumentaciju), druga runda PASS. Posle toga je dopunjena samo jedna rečenica u `docs/security.md`.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju, X-u, Slack-u ni Paddle-u. Nema migracije ni novih paketa.

## Šta je urađeno

**1. Testovi pristupa.** Svaka serverska akcija se pokreće: bez prijave, bez pozivnice, sa opozvanim pristupom i dok se nalog briše. Akcije koje primaju ID reda pokreću se i kao drugi korisnik sa tuđim ID-jevima, i kao vlasnik. Rute su pokrivene na isti način tamo gde ima smisla. **Nijedna akcija ni ruta nije dala ni promenila tuđe podatke.** Nova akcija ili ruta obara test dok se ne upiše u tabelu.

**2. Nađeno i ispravljeno:**
- **Preusmeravanje na tuđi sajt posle prijave.** Biblioteka za prijavu prati `?redirectTo=` iz linka bez provere. Link ka pravoj Scout prijavi mogao je posle prijave da odvede korisnika na lažni sajt. Sada se prate samo putanje na Scout-u.
- **`/dev/runs` je u produkciji bio otvoren svim testerima** kad je `SCOUT_TEST_MODE=true`. Videli su samo troškove i modele svojih skeniranja, ne tuđe podatke. Sada ga vide samo interni nalozi.
- **Paddle webhook** je u log upisivao celu grešku, koja može da sadrži podatke. Sada upisuje skraćenu.

**3. Ograničenja po osobi** za akcije koje ih nisu imale: email za potvrdu (5 na sat), Slack (40), kupovina i promena plana (30), CSV uvoz (20), novi redovi kao što su beleške i kopije nacrta (120), provere nacrta (120 u minutu). Otkazivanje pretplate i Paddle portal namerno nemaju ograničenje.

**4. Bezbednosna zaglavlja** na svakom odgovoru; ranije ih nije bilo. Zabrana prikaza Scout-a unutar drugog sajta, HTTPS i slično važe odmah. Puna CSP zaštita za sada samo prijavljuje šta bi blokirala, jer nije proverena u pregledaču.

**5. Tajne u repozitorijumu.** Napisan je skener, ali **nije pokrenut**: komanda traži odobrenje, a testirane su samo njegove funkcije. Umesto toga sam pretražio trenutne fajlove i git istoriju po poznatim oblicima ključeva. U trenutnim fajlovima pogoci su samo izmišljeni ključevi i lozinke u testovima. U istoriji se poklapaju i `.env.example` i `lib/paddle/api.ts` (commit faf0531). Smatram da su to samo pomenuti prefiksi ključeva, ali te stare verzije nisam otvarao. Od env fajlova, ključeva i kopija baze, u git je ikad ušao samo `.env.example`.

**6. Spisak direktnih paketa i verzija** je u `docs/security.md`. Tri produkciona paketa su probne verzije: oba Neon Auth paketa i `drizzle-orm`.

**7. Ispravljen nestabilan stari test** (`tests/day65.test.ts`). Pao je jednom i ovog puta. Uzrok: uzimao je „prvi“ red bez zadatog redosleda. To je verovatno i pad iz Day 73. Očekivanja testa su ista.

## Promenjeni fajlovi

- Novo: `lib/security/headers.ts`, `lib/auth/redirect.ts`, `services/security/userLimits.ts`, `scripts/scan-secrets.ts`, `docs/security.md`
- Ograničenja: deset fajlova u `actions/` (`account`, `billing`, `brain`, `content`, `eval`, `leads`, `notifications`, `onboarding`, `strategy`, `watchlist`), `app/api/draft-checks/route.ts`, `services/beta/requestAccess.ts`
- Ostalo: `next.config.ts`, `app/providers.tsx`, `app/dev/runs/page.tsx`, `app/api/webhooks/paddle/route.ts`, `scripts/ops/check-deploy-config.ts`
- Testovi: `tests/day76.test.ts` i `tests/helpers/session.ts` (novo), `tests/helpers/db.ts`, `tests/day65.test.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1148/1148, od toga 18 novih. Prethodni prolaz: 1146/1147, pao je test iz tačke 7 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| `scripts/scan-secrets.ts` | nije pokrenut, čeka vlasnika |
| `npm audit` | nije pokrenut, čeka vlasnika (traži mrežu) |
| QA u pregledaču | nije rađen, čeka vlasnika |

Zabrana `/dev/runs` i veza sa bibliotekom za prijavu proverene su samo čitanjem izvornog koda u testu, ne u pregledaču.

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- **Zaglavlja, ograničenja i zabrana `/dev/runs` nisu iza flaga:** važe čim se kod objavi.
- `CSP_ENFORCED` ostaje neupisan do provere u pregledaču. Čita se pri build-u, pa promena traži novo objavljivanje.
- Ograničenja traže `TOKEN_ENCRYPTION_KEY`. Bez njega ograničene akcije odbijaju zahtev.

## Otvorena pitanja za vlasnika

1. **Pokreni dve komande:** `npx tsx scripts/scan-secrets.ts` i `npm audit --omit=dev`. Ako skener nađe pravu tajnu, prvo zameni taj ključ.
2. **Primeni malu zakrpu** u `app/auth/[path]/page.tsx`. Autopilot ne može da snimi fajlove sa zagradama u putanji. Već prijavljenog korisnika link sa tab znakom (`/<tab>/evil.example`) i dalje može da odvede na drugi sajt. To da ga URL parser čita kao drugi sajt je potvrđeno; u pregledaču nije isprobano. Obriši funkciju `safeRedirect` i zameni:

   ```ts
   import { sameSitePath } from "@/lib/auth/redirect";
   // …
   if (user) redirect(sameSitePath(redirectTo));
   ```

3. **Pre uključivanja CSP-a:** otvori prijavu, Paddle **Sandbox** kupovinu, Settings i Studio sa otvorenom konzolom. Ako nema poruka „Content Security Policy“, može `CSP_ENFORCED=true`. Paddle adrese u pravilima nisu proverene sa njihovom dokumentacijom.
4. **Pre otvaranja registracije:** proveri u Neon konzoli spisak dozvoljenih domena. Samo on štiti povratnu adresu u emailovima i pri prijavi preko drugih servisa.

## Rizici i ograničenja

- CSP dozvoljava skripte upisane u samu stranicu, jer Scout unapred pravi delove stranica. Zato ograničava odakle se kod učitava i kuda idu podaci, ali ne zaustavlja ubačenu skriptu.
- Ako brojači ne rade, ograničene akcije odbijaju zahtev umesto da ga propuste.
- „Done“ na podsetniku (`item:`, `task:`) pamti odluku i kad red ne postoji. Upisuje se samo kod onoga ko je kliknuo, pa nije opasno.
- Broj pokušaja prijave ograničava Neon Auth. Njegova podešavanja nisu proverena.
- Tokom rada sam ispisao imena promenljivih i komentare iz `.env.example`, bez vrednosti. Pravilo zabranjuje čitanje svih `.env*` fajlova, pa to navodim. Pravi `.env` fajlovi nisu otvarani.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 77: spremnost za javno lansiranje, sa isključenim flagovima.

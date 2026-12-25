# Day 72: Pregled troškova i performansi API-ja

**Status:** gotovo
**Commit:** 7407c13 na grani autopilot
**Reviewer:** PASS (posle 2 runde). Tri sitne ispravke teksta u dokumentima posle druge runde nisu ponovo pregledane.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Limiti, cene i modeli u produkciji nisu menjani. **Cene nisu ponovo proverene na sajtovima OpenAI-ja i X-a**, jer pristup internetu nije bio dozvoljen: korišćene su one iz koda, iz novembra 2026.

## Šta je urađeno

**1. Pregled troškova: `docs/cost-model.md`**

Test meri stvarnu veličinu zahteva za 15 AI operacija, sa izmišljenim podacima, i poredi je sa procenama u kodu. Očekivani troškovi su uglavnom procene, jer dužina odgovora modela za većinu operacija nikad nije merena.

- `LEAD_CHECK_USD` je približno tačan: $0.015 po objavi, očekivano $0.017.
- Ocenjivanje 10 objava rezerviše $0.36, a košta oko $0.06. Zato skeniranja pred kraj mesečnog limita postaju sporija i manja pre nego što se novac stvarno potroši.
- Procene za pisanje (`CONTENT_USD`, `REVISION_USD`) i za trendove (`INSIGHT_USD`) su preniske, a za strategiju (`STRATEGY_USD`) previsoka. Mesečni limit i dalje važi.
- Pretraga tema troši do tri puta više od mesečnog limita ($4) nego što plan prikazuje, jer se naplaćuju i autori objava. Nije provereno da li ih X zaista naplaćuje.
- Lokalno podešavanje ocenjivanja je `default` umesto `low`. To košta oko 70% više i dvostruko je sporije (mereno u novembru na 40 objava, po 3 prolaza), bez dosledne koristi. Uzorak je mali.

**2. Zajednički keš za proveru X naloga** (`SHARED_HANDLE_CACHE_ENABLED`, isključeno)
- Odgovor X-a čuva se u bazi oko 24 sata i deli među korisnicima. Sačuvan odgovor ne košta ništa.
- Čuva samo javni profil, ne i ko ga je tražio. Briše se automatski, i kad se traži uklanjanje sadržaja autora.
- Ušteda je mala: $0.01 po ponovljenoj proveri.
- Objave praćenih naloga se već dele među korisnicima, pa im dodatni keš ne treba.

**3. Manji model za dva koraka** (`LIGHT_MODEL_ENABLED`, isključeno)
- Samo za predloge ključnih reči i profila kupca, koje korisnik pregleda pre upotrebe.
- Očekivano oko 85% jeftinije po pozivu, ali su pozivi retki, pa je ušteda nekoliko centi mesečno. Kvalitet nije proveren.
- Ocenjivanje ostaje na glavnom modelu: u ranijem merenju manji model je našao 16% dobrih razgovora, a glavni 67%. Pisanje takođe ostaje, jer na manjem modelu nije mereno.

## Promenjeni fajlovi

- Novo: `docs/cost-model.md`, `db/queries/xHandleCache.ts`, `tests/day72.test.ts`, migracija `drizzle/20261225121454_x_handle_cache/` i njen rollback u `drizzle/rollbacks/`
- Keš: `services/x/lookupHandle.ts`, `db/schema.ts`, `db/queries/compliance.ts`, `services/scheduler/cleanup.ts`, `lib/compliance/retention.ts`
- Manji model: `lib/ai/client.ts`, `services/discovery/suggest.ts`, `services/leads/icp.ts`
- Ostalo: `lib/features.ts`, `scripts/ops/check-deploy-config.ts`, `docs/release-runbook.md`, `app/privacy/page.tsx` (rok čuvanja keša), `tests/helpers/mocks.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` (konačan kod) | 1098/1098, od toga 12 novih |
| `npx tsc --noEmit` (konačan kod) | bez grešaka |
| `npx eslint .` (konačan kod) | bez grešaka |
| `guard.ts build` (konačan kod) | uspešan |
| `drizzle-kit check` | uspešan |
| `guard.ts migrate-test` | primenjena na `scout_test` |
| `guard.ts rollback-check` | uspešan (55 → 54 → 55, šema ista). Posle toga je u rollback fajlu menjan samo komentar |
| QA u pregledaču | nije rađen |

Posle poslednjeg pokretanja testova menjan je samo tekst u `docs/cost-model.md` i `docs/release-runbook.md`.

## Čeka produkciju (migracije, env promenljive, flagovi)

- Migracija 55, `20261225121454_x_handle_cache`: nova tabela, ništa postojeće se ne menja. Potrebna je pre uključivanja keša. Kod je napisan da radi i bez nje, ali taj slučaj nema automatski test.
- `SHARED_HANDLE_CACHE_ENABLED`, `LIGHT_MODEL_ENABLED`, `OPENAI_LIGHT_MODEL`: opcione, upisane u `docs/release-runbook.md`.

## Otvorena pitanja za vlasnika

1. **Vercel:** da li je `OPENAI_SCORING_REASONING_EFFORT` prazna ili `low`? Ako je `default`, predlog je da se ukloni. Ovo je najveća moguća ušteda.
2. **X Developer Console:** da li X u pretragama naplaćuje i autore? Od toga zavisi šta se ispravlja: brojanje u planu ili naplata u kodu.
3. **Predlozi iz `docs/cost-model.md`, odeljak 6:** da li da ispravim procene (tačka 4) i smanjim najveću dužinu odgovora pri ocenjivanju sa 8.000 na 5.000 tokena (tačka 3)? Predlog je da za oba.
4. **Keš:** da li da se uključi posle migracije? Predlog je da.
5. **Manji model:** predlog je da ostane isključen dok se ne potvrdi cena `gpt-5.4-mini` i ne proba sa pravim pozivom (G3).

## Rizici i ograničenja

- Cene u kodu mogu biti zastarele. Cena manjeg modela je sa nezvaničnih sajtova.
- Ako dva korisnika prvi put provere isti nalog u istom trenutku, oba plaćaju po $0.01.
- Uz uključen keš, promena imena ili slike naloga na X-u može da se vidi tek posle jednog dana.
- Da „use cache“ na Vercelu ne čuva odgovore između zahteva zaključeno je iz Next.js dokumentacije, nije izmereno.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 73: nedeljni pregled rasta.

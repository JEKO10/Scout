# P3: Scenario i storyboard za kratak video (prototip, flag isključen)

**Status:** gotovo kao prototip, uz pregled u pregledaču koji čeka tebe
**Commit:** 3ed3b99 na grani autopilot
**Reviewer:** PASS u prvoj rundi, sa četiri primedbe. Dve su ispravljene posle pregleda i reviewer ih nije ponovo gledao; pokrivene su proverama ispod. Druge dve su u odeljku „Rizici i ograničenja“.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa.

## Šta je urađeno

Sve je iza `VIDEO_SCRIPT_ENABLED`, podrazumevano isključeno. Dok je isključeno, Content Studio radi kao do sada.

Novi panel „Script a short video“ u Content Studiju:

1. **Izvor:** tema ili tekst (10 do 10.000 karaktera), ili jedan od 20 najnovijih nacrta.
2. **Izbor:** dužina do 30, 60 ili 90 sekundi, cilj, i šta se vidi: osoba pred kamerom, snimak ekrana ili drugi kadrovi uz glas.
3. **Rezultat, scenu po scenu:** šta se kaže, šta se snima i šta piše na ekranu, sa vremenom svake scene.
4. **Kopiranje:** ceo plan ili samo reči za čitanje.

**Vreme računa Scout, ne AI:** iz broja reči, oko 150 u minutu. Ako je scenario više od 20% duži od izabrane dužine, dobija napomenu.

**Provere:** broj ili tvrdnja koje nema u profilu, objavama ili unetom tekstu dobija napomenu „Check first“, i u govoru, i u tekstu na ekranu, i u opisu kadra, i u naslovu.

**„Storyboard“ je ovde samo tekst.** Scout ne pravi slike, glas ni video.

**Ništa se ne čuva,** ni uneti tekst ni scenario. Scenario nije objava za X, pa ne ide među nacrte.

Posle pregleda ispravljeno: opis kadra i naslov nisu bili provereni, a prekid veze tokom pisanja mogao je da obriše prethodni scenario sa ekrana.

## Promenjeni fajlovi

- Novo: `lib/content/video.ts`, `services/content/video.ts`, `components/content/VideoScriptStudio.tsx`, `tests/p3.test.ts`
- Studio: `actions/content.ts`, `app/studio/page.tsx`, `app/globals.css` (samo komentar)
- Ostalo: `lib/features.ts`, `lib/analytics/events.ts`, `scripts/ops/check-deploy-config.ts`, `docs/cost-model.md`, `docs/release-runbook.md`
- Testovi: `tests/day72.test.ts` (trošak), `tests/day76.test.ts` (ovlašćenja), `tests/helpers/mocks.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1204/1204, od toga 12 novih |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `VIDEO_SCRIPT_ENABLED`: opciona, ostaje isključena dok ne odlučiš. Upisana je u `docs/release-runbook.md`.

## Otvorena pitanja za vlasnika

1. **Pogledaj panel lokalno** na `/studio` sa `VIDEO_SCRIPT_ENABLED=true`, i na 375px. Klik na „Write the script“ je pravi, plaćen poziv ako je podešen OpenAI ključ, pa klikni tek uz G3.
2. **Da li uključiti testerima?** Predlog: ne u prvoj beti. Scout obećava razgovore i odgovore na X-u, a video je sporedan. Ako ga uključiš, prvo kratka provera sa pravim modelom (G3) i ista rečenica u Privacy Policy kao za P2.
3. **Da li scenario treba da se čuva?** Predlog: tek ako ga ljudi budu koristili. Za to treba nova tabela, dakle migracija.

## Rizici i ograničenja

- **Kvalitet nije proveren.** Testovi koriste izmišljene odgovore umesto pravog modela.
- **Dug scenario može da se prekine.** Limit izlaza je 1.800 tokena, zajedno sa razmišljanjem modela. Ako se probije, poziv se plaća, a korisnik dobija samo poruku da pokuša ponovo. Proveriti uz G3, posebno za 90 sekundi.
- Uneti tekst se računa kao korisnikova činjenica, i kad je samo pitanje. „Do 90% of startups fail?“ znači da „90%“ u scenariju neće dobiti napomenu.
- Vreme je procena za običan tempo govora. Pauze i snimak ekrana bez govora traju duže.
- Za najduži engleski tekst procena je oko $0.05 po kliku, iz budžeta za pisanje, a rezerviše se do $0.13. Izlaz modela je procenjen, nije meren.
- Scenario se gubi kad se stranica osveži ili zatvori. Panel to kaže.

## Sledeće

P4: dokument o koordinaciji više agenata (`docs/research/multi-agent.md`), bez koda. Posle toga sve preostalo čeka vlasnika.

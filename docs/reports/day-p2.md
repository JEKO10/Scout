# P2: Od tvog teksta do objava (prototip, flag isključen)

**Status:** gotovo kao prototip, uz pregled u pregledaču koji čeka tebe
**Commit:** dffe1d9 na grani autopilot
**Reviewer:** PASS u drugoj rundi. Prva je bila NEEDS_WORK sa devet primedbi. Tri sitne primedbe iz druge runde sređene su posle pregleda i reviewer ih nije ponovo gledao; pokrivene su proverama ispod.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa.

## Šta je urađeno

Sve je iza `CONTENT_REPURPOSING_ENABLED`, podrazumevano isključeno. Dok je isključeno, Content Studio radi kao do sada.

Novi panel „Reuse something you wrote“ u Content Studiju:

1. **Izvor:** korisnik nalepi svoj tekst (100 do 10.000 karaktera) ili izabere jedan od svojih 20 najnovijih nacrta.
2. **Rezultat, po izboru:**
   - do tri odvojene objave za X, svaka sačuvana kao nacrt
   - jedan thread, sačuvan kao nacrt
   - opis za Instagram, koji se samo prikaže i kopira. Scout ga ne čuva i ne povezuje se sa Instagramom.
3. **Provere:** broj ili tvrdnja koje nema u korisnikovom tekstu dobija napomenu „Check first“. Skoro iste objave se izbacuju.

**Nalepljeni tekst se ne čuva.** Uz nacrt ostaje samo kratak opis poente koji napiše AI, pa kasnije „Regenerate“ radi od te poente, a ne od celog teksta.

**Greška koju je našao reviewer (ispravljena):** forma je mogla da prikaže „Text I paste“, a da plaćeni poziv obradi ranije izabran nacrt koji je u međuvremenu ispao sa liste.

## Promenjeni fajlovi

- Novo: `lib/content/repurpose.ts`, `services/content/repurpose.ts`, `components/content/RepurposeContent.tsx`, `tests/p2.test.ts`
- Studio: `actions/content.ts`, `app/studio/page.tsx`, `app/globals.css`, `db/queries/content.ts`
- Ostalo: `lib/features.ts`, `lib/analytics/events.ts`, `scripts/ops/check-deploy-config.ts`, `docs/cost-model.md`, `docs/release-runbook.md`
- Testovi: `tests/day72.test.ts` (trošak), `tests/day76.test.ts` (ovlašćenja), `tests/helpers/mocks.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1192/1192, od toga 15 novih |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `CONTENT_REPURPOSING_ENABLED`: opciona, ostaje isključena dok ne odlučiš. Upisana je u `docs/release-runbook.md`.

## Otvorena pitanja za vlasnika

1. **Pogledaj panel lokalno** na `/studio` sa `CONTENT_REPURPOSING_ENABLED=true`, i na 375px. Klik na „Rework it“ je pravi, plaćen poziv ako je podešen OpenAI ključ, pa klikni tek uz G3.
2. **Da li da u Privacy Policy dodamo rečenicu da se nalepljeni tekst šalje OpenAI-ju?** Predlog: da, uz Day 66c i obavezno pre uključivanja. Panel to već kaže, a stranica još ne. Nisam je menjao jer funkcija nije uključena.
3. **Da li uključiti testerima?** Predlog: tek posle kratke provere sa pravim modelom (G3).

## Rizici i ograničenja

- **Kvalitet nije proveren.** Testovi koriste izmišljene odgovore umesto pravog modela.
- AI dobija nalog da ne dodaje činjenice, ali to ne može da se garantuje. Provere hvataju brojeve i neke tvrdnje u prvom licu, ne sve.
- Scout ne može da zna da li je nalepljeni tekst zaista korisnikov. Panel samo traži da bude.
- Za najduži engleski tekst procena je oko $0.04 po kliku, iz budžeta za pisanje, a rezerviše se do $0.13. Izlaz modela je procenjen, nije meren.
- Opis za Instagram se gubi kad se stranica osveži ili zatvori.
- Limit od 2.200 karaktera za opis na Instagramu je iz znanja modela i nije proveren na internetu.

## Sledeće

P3: prototip za Video Script i Storyboard Studio, iza isključenog flaga. Posle toga ostaje P4, samo dokument.

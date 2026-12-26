# Day 85: Pristupačnost glavnog toka

**Status:** gotovo u kodu; provera u browseru i sa čitačem ekrana čeka tebe
**Commit:** 6832e7b na grani autopilot
**Reviewer:** PASS u obe runde. U prvoj je našao 14 manjih problema, u drugoj još 3; najvažniji je bio da posle uklanjanja posta drugi Enter pokrene plaćenu AI izmenu. Dva su ostala otvorena i navedena su dole: testovi za pomeranje fokusa i kartice na Home. Ispravke iz druge runde prošle su sve provere, ali ih reviewer nije ponovo gledao.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema novih funkcija, prekidača, paketa ni migracija.

## Šta je urađeno

Pregledani su onboarding, Home, Opportunities, Watchlist, Studio, podešavanja i cene. Pregled je rađen čitanjem koda i računanjem kontrasta iz `globals.css`, ne u browseru.

| Problem | Ekran | Ishod |
|---|---|---|
| Sivi, zeleni, crveni i plavi tekst ispod kontrasta 4,5:1 | svi | ispravljeno: nešto tamnije nijanse samo za tekst; tačke, trake i ivice su ostale iste |
| Pauzirani nalozi, teme i naučeni obrasci bili su izbledeli zajedno sa tekstom | Watchlist, Discovery, Scout Brain | ispravljeno: bledi samo slika ili pozadina |
| Fokus se slabo video ili se nije video | polja, „+ Add“, izbor X naloga | ispravljeno: isti plavi okvir svuda |
| Nije bilo načina da se meni preskoči tastaturom | sve strane sa menijem | ispravljeno: „Skip to content“ na prvi Tab |
| Zatvoren meni na telefonu je i dalje primao fokus | sve strane sa menijem | ispravljeno; Escape ga zatvara i vraća fokus na dugme |
| Meni nije govorio koja je strana otvorena | sve strane sa menijem | ispravljeno |
| Poruke o rezultatu su se pojavljivale tako da ih čitač ekrana često preskoči | 32 komponente kroz ceo tok | ispravljeno: zajednički `LiveRegion` je stalno na strani |
| Pravljenje Brain-a, prvo skeniranje, nove ideje i AI izmene nisu se najavljivali | onboarding, Studio, Home | ispravljeno |
| Fokus se gubio kad dugme nestane | Skip i Undo, Generate Reply, uklanjanje naloga, „+ Add“, uklanjanje posta iz niza, feedback, zvonce, onboarding | ispravljeno |
| Dva izbora bez naziva („Minimum score“, „Alerts per day“) | podešavanja | ispravljeno |
| Dugmad istog naziva bez konteksta (Pause, + Add, Remove, Shorten) | Watchlist, Scout Brain, Studio | ispravljeno: čitač čuje i na šta se odnose; vidljivi tekst je isti |
| Izbor X naloga nije bio čitljiv čitaču ekrana | podešavanja | ispravljeno |
| „Type DELETE to confirm“ se prikazivalo iza otvorenog prozora | brisanje naloga | ispravljeno: greška je u prozoru |
| „About you“ nije vodio na polje koje nedostaje | onboarding | ispravljeno |
| Brojač znakova se čitao na svaki pritisak tastera | odgovori | ispravljeno: čita se uz polje |
| Animacije sa odlaganjem uz „reduced motion“ | sve | ispravljeno |
| Kartica na Home koja se cela zameni (odobreno, odbijeno) ne dobija fokus, a poruka možda neće biti pročitana dok je `INBOX_SPEED_ENABLED` isključen | Home | preskočeno: traži izmenu toka kartica, bolje posle provere sa čitačem ekrana |
| Redosled naslova (h1 pa h3) | lista prilika | preskočeno: traži promenu strukture strane |
| Strane sa dinamičkom putanjom: `app/studio/[id]`, `app/opportunities/[id]`, `app/account/[path]` | Studio, prilika, nalog | preskočeno: guard ne može da commituje putanje sa uglastim zagradama. Njihove komponente su pregledane |
| Forme za prijavu | prijava | preskočeno: dolaze iz Neon Auth paketa |
| Iste kasne poruke na stranama van ove stavke | CRM, Leads, Automations, Autopilot, Trends, Growth, Discovery, Strategy, Memory, Eval | preskočeno: nisu u glavnom toku; `LiveRegion` može da se upotrebi i tamo |
| Dugme koje je isključeno dok radi može da izgubi fokus | više ekrana | preskočeno: zavisi od browsera, treba proveriti uživo |

## Promenjeni fajlovi

- Novo: `components/ui/LiveRegion.tsx`, `tests/day85.test.ts`, `docs/reports/day-85.md`
- Izmenjeno: `app/globals.css` i 42 komponente (`git show --stat 6832e7b`), `docs/autopilot/STATE.md`, `docs/roadmap.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

Sve je pokrenuto na konačnom kodu, posle poslednje ispravke.

| Provera | Rezultat |
|---|---|
| `npm test` | 1269/1269 (9 novih) |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan: šema nije menjana |

Novi test računa kontrast svakog teksta iz `globals.css` i proverava nazive polja, poruke, meni, link za preskakanje i animacije. **Ne** pokriva pomeranje fokusa, providnost (`opacity`) ni pozadine koje dolaze od roditeljskog elementa.

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo.

## Otvorena pitanja za vlasnika

Nema novih odluka. Uz pregled u browseru (`docs/qa-session.md`) dodaj oko 15 minuta:

1. Samo tastaturom: Tab na Home, „Skip to content“, pa Skip i Undo na prilici, Generate Reply i uklanjanje naloga sa Watchliste. Fokus mora stalno da se vidi.
2. Na širini telefona: otvori meni, zatvori ga sa Escape i proveri da Tab ne ulazi u zatvoren meni.
3. Sa čitačem ekrana (NVDA je besplatan): prvo skeniranje i pravljenje Brain-a treba da se najave.
4. Pogledaj da li ti odgovaraju malo tamnije nijanse teksta.

## Rizici i ograničenja

- Ništa nije isprobano u pravom browseru ni sa čitačem ekrana.
- Neke poruke i koraci onboardinga sada imaju omotač oko sebe, pa su mogući sitni pomaci u razmaku.
- Grana se šalje na GitHub kao rezerva. Dok ne proveriš AP1, ne zna se da li Vercel od nje pravi Preview nad produkcionom bazom.

## Sledeće

Day 86: performanse.

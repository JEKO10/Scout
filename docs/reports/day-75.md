# Day 75: Nova početna stranica i cene

**Status:** gotovo
**Commit:** 5d26e0c na grani autopilot
**Reviewer:** PASS (prva runda, uz 7 manjih primedbi). Ispravke posle toga nisu ponovo pregledane, ali su prošle sve provere.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju, X-u ni Paddle-u. Nema migracije ni novih paketa.

## Šta je urađeno

**1. Početna stranica govori o jednom ishodu.** Naslov je tvoja rečenica iz roadmap-a, od reči do reči. Problem, koraci, funkcije, „Why Scout“ i pitanja su prepisani oko nje. Isti novi opis koriste naslov u pregledaču, pretraga i slika za deljenje.

**2. Naslov trenutno obećava više nego što beta radi**, na dva mesta:
- „replies already written“: automatska priprema je isključena (`INBOX_AUTO_PREPARE_ENABLED`), pa se odgovor piše tek kad korisnik dodirne „Prepare reply“.
- „Every morning“: automatsko skeniranje se uključuje u podešavanjima i računa se od tog trenutka. Ne postoji podešavanje sata.

Tekst odmah ispod naslova objašnjava prvo, a pitanja na dnu oba. Ostatak stranice ne ponavlja ta obećanja. Odluka je tvoja (pitanje 1).

**3. Lead Scout se više ne reklamira.** Isključen je za betu od Day 66b1, a stranica ga je i dalje nudila. Zamenilo ga je pretraživanje po temama, koje radi.

**4. Founding ponuda** je nova sekcija iza flaga `FOUNDING_SECTION_ENABLED`, koji je isključen. Dok nema cene, piše „Founding price: to be announced“. Ne pominje broj mesta, rok ni popust, jer ništa od toga nije odlučeno. Dugme vodi na zahtev za betu, a klikovi se broje bez podataka o posetiocu.

**5. Lista čekanja** je postojeći formular za betu pod novim naslovom. Podaci koji se čuvaju i njihova svrha su isti.

**6. Stranica `/pricing`:** novi uvod i četiri pitanja o planovima. Ispravljene su i sitnice ostale od Day 67:
- Nalog sa pauziranom pretplatom više ne vidi dugme za kupovinu, nego vezu ka upravljanju pretplatom.
- Nalog kome je pozivnica istekla više ne vidi „Open dashboard“ ni „Join the waitlist“ (nijedno nije radilo).
- Nalog kome je pristup opozvan dobio je vezu ka stranici sa svojom naplatom.

Nema izmišljenih utisaka korisnika, brojeva ni logotipa.

## Promenjeni fajlovi

- Tekst i prikaz: `lib/site/landing.ts`, `app/page.tsx`, `app/layout.tsx`, `app/opengraph-image.tsx`, `app/globals.css`
- Cene: `app/pricing/page.tsx`, `components/pricing/PricingPlans.tsx`, `lib/billing/pricing.ts`
- Flag, događaj i provera pre objavljivanja: `lib/features.ts`, `lib/analytics/events.ts`, `scripts/ops/check-deploy-config.ts`
- Testovi: `tests/day75.test.ts` (novo), `tests/day48.test.ts` (očekuje novi tekst), `tests/day67.test.ts` (dva nova polja i jedna nova provera)

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

Sve je pokrenuto na konačnom kodu.

| Provera | Rezultat |
|---|---|
| `npm test` | 1130/1130, od toga 8 novih |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan; founding sekcije nema u izgrađenoj stranici |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- **Novi tekst nije iza flaga:** pojaviće se čim se ovaj kod objavi. Zato pitanje 1 treba rešiti pre toga.
- `FOUNDING_SECTION_ENABLED` ostaje isključen. Čita se pri build-u, pa promena traži novo objavljivanje.

## Otvorena pitanja za vlasnika

1. **Naslov, pre objavljivanja:** da li ostaje ovakav dok odgovori ne nastaju unapred? Predlog za betu: „The X conversations worth joining, with replies in your voice one tap away.“ Menja se u `HERO.title` (`lib/site/landing.ts`) i u dva testa. Druga mogućnost je da se uključi automatska priprema. I tada je korisnik mora sam uključiti, a Starter dobija najviše 3 pripremljena odgovora nedeljno.
2. **Founding sekcija:** da li da se prikaže i pre nego što postoji cena? Predlog: tek kad upišeš cenu (vezano za pitanje 1 iz Day 67).
3. **Pregled u pregledaču:** `/` i `/pricing`, i na 375px. Lokalno uključiti `FOUNDING_SECTION_ENABLED=true` da se vidi i ta sekcija. Pogledati i dužinu naslova i sliku za deljenje (`/opengraph-image`).

## Rizici i ograničenja

- Prijavljen korisnik koji nikad nije pozvan na `/pricing` i dalje vidi „Open dashboard“ i listu čekanja, pa ga server vrati na `/no-access`. Tako je bilo i ranije.
- Politika privatnosti i uslovi i dalje opisuju Lead Scout. Nisu menjani jer pravni tekst čeka G1 (Day 66c).
- Da li novi tekst dovodi više prijava, zna se tek kad ga vide pravi posetioci.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 76: bezbednost i produkcioni QA (lokalno).

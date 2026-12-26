# Day 79: Sređivanje zaostalih sitnica

**Status:** gotovo, uz pregled u pregledaču koji čeka tebe
**Commit:** 3dc3a42 na grani autopilot
**Reviewer:** PASS, sa šest manjih primedbi. Pet je ispravljeno posle pregleda, a jedna je preskočena uz razlog (vidi tabelu). Te ispravke reviewer nije ponovo gledao; pokrivene su proverama ispod.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa.

Prethodni ciklus je prekinut pre commita, pa je ovaj nastavio njegov rad i ponovo pokrenuo sve provere.

## Šta je urađeno

Prošao sam „Rizici i ograničenja“ i neispravljene primedbe u svim izveštajima od Day 66b1 do P4.

### Ispravljeno

| Stavka | Izveštaj | Šta se promenilo |
|---|---|---|
| Tekstovi pominju leadove dok je Lead Scout isključen | 66b1 | Automations, Growth Strategy, Autopilot, Scout Team i Settings ih tada ne pominju |
| Razlog „Lead Scout advises not engaging…“ | 66b1 | Novi tekst ne pominje nijednu funkciju: „Better left alone…“ |
| Opcija „lead brief“ bez mogućeg kupca | 66b1 | Ne nudi se dok je Lead Scout isključen |
| Međuverzija ostaje u lokalnoj kopiji | 66b3 | Kad se tekst vrati na sačuvani, čuva se ponuđena kopija, ne međuverzija |
| Logovanje celih grešaka | 66b3 | Serverski logovi više ne sadrže vrednosti iz upita bazi (nacrte, odgovore) |
| `/pricing` za isteklu pozivnicu i pauziranu pretplatu | 67 | Ispravljeno još na Day 75 |
| `/pricing` za prijavljenog koji nije pozvan | 75 | Vidi „Check your access“ umesto kupovine i liste čekanja |
| „Run Scout“ se pojavljuje dvaput | 68 | Na Home ostaje samo dugme iz liste prvih koraka |
| Pogrešan razlog za praznu listu | 68 | Ako nema neocenjenih objava, ne piše da nisu ocenjene |
| „The 37% drop surprised me“ dobija upozorenje | 69 | Tuđi broj uz reakciju više ne dobija upozorenje |
| Tri odobravanja nisu dovoljna za učenje teme | 70 | Tri skorašnja su dovoljna, samo uz `STYLE_LEARNING_ENABLED` |
| Predlog iz Review se računa kao korisnikova izmena | 70 | Nepromenjen predlog se računa kao Scout-ov tekst |
| Učenje iz odgovora posle poništavanja | 71 | Ako je učenje obnovljeno posle odluke, obnavlja se ponovo bez nje |
| Poništavanje i odobravanje za objavu u istom trenutku | 71 | Uspeva samo jedno od ta dva |
| „Done“ na podsetniku koji ne postoji | 76 | Odbija se i ništa se ne pamti |
| AI promeni izabranu rečenicu | 78 | Korisnik dobija poruku i link do nacrta |
| Prekid veze u Repurpose panelu | P3 | Prikazuje se poruka, a tekst ostaje na ekranu |
| Pitanje se računa kao činjenica | P3 | „Do 90% of startups fail?“ više ne potvrđuje „90%“ |
| Obrisan trend ostaje u sledećem koraku | P4 | Korak i ugao nestaju, osim ako ih drži nešto drugo |

### Preskočeno

| Stavka | Izveštaj | Zašto |
|---|---|---|
| Testovi za `startLeadReplyAction` i `leadOpenedAction` | 66b1 | To je Day 80 |
| Događaji iz dve akcije provereni samo čitanjem koda | 68 | Predlog: uz Day 80 |
| Prioritet za lead ostaje do kraja dana | 66b1 | Sam nestaje sutradan |
| Brisanje kopije pri prijavi drugog profila | 66b3 | Popravka bi mogla da sačuva tekst prethodne osobe. Kopija se ionako ponovo upisuje pri sledećem slovu |
| Isto pravilo obračuna za X klijent | 66b2 | Zavisi od toga kako X naplaćuje neuspele zahteve |
| Poređenje sa Paddle-om kad otkazivanje ne stigne | 67 | Nova funkcija, ne sitnica |
| Pogrešna AI verzija pri poređenju | 70 | Vreme prihvatanja se ne čuva, verovatno traži migraciju |
| Učenje iz Studija, slobodnih zahteva i Opportunities | 70 | Nova funkcija |
| Kopiranje objave se ne beleži na serveru | 71 | Nova funkcija; dugme za poništavanje se već sakrije |
| Trajanje poruke o uspehu | 71 | Razlika je zanemarljiva |
| Dva korisnika prvi put proveravaju isti nalog | 72 | Najviše $0.01 po slučaju |
| Prazan odgovor X-a se ne beleži | 73 | Traži novo polje, dakle migraciju |
| Zajednički dnevni limiti, broj novih naloga | 77 | Tvoja odluka pre javnog lansiranja |
| Stranica trenda `app/trends/[id]` | 78 | Guard ne prima putanje sa uglastim zagradama |
| Lead Scout u pravnim tekstovima | 75 | Čeka G1 (Day 66c) |
| Kvalitet AI tekstova, izlaz i cene modela | 69, 72, 78, P2, P3, P4 | Čeka G3 ili pristup internetu |

Ostalo iz tih odeljaka su namerna ponašanja ili ograničenja merenja, a ne greške.

## Promenjeni fajlovi

63 fajla. Najvažniji:

- Baza (upiti, bez promene šeme): `db/queries/inbox.ts`, `db/queries/publications.ts`
- Odluke i objavljivanje: `services/inbox/inbox.ts`, `services/x/publishing.ts`
- Pristup i cene: `services/beta/access.ts`, `app/pricing/page.tsx`, `components/pricing/PricingPlans.tsx`
- Autopilot: `lib/autopilot/tasks.ts`, `lib/autopilot/team.ts`, `lib/autopilot/types.ts`
- Provere i učenje: `lib/quality/checks.ts`, `lib/inbox/learning.ts`
- Logovi: većina fajlova u `actions/` i `services/`, po jedan ili dva reda
- Testovi: `tests/day79.test.ts` (novo, 20 testova), `tests/day76.test.ts` (dva poznata izuzetka su uklonjena, pa je test stroži)

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1224/1224, od toga 20 novih |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

Nema novih migracija, promenljivih ni flagova. Većina ispravki nije iza flaga i važi čim se kod objavi.

## Otvorena pitanja za vlasnika

1. **Pogledaj lokalno, i na 375px:** `/pricing` sa nalogom koji nije pozvan, i `/automations`, `/strategy` i `/autopilot` sa `LEAD_SCOUT_ENABLED=false`. Ne blokira.

## Rizici i ograničenja

- Zaključavanje nacrta je testirano na lokalnom Postgresu. Neon drajver nije isproban. Proveriti pre uključivanja `X_PUBLISHING_ENABLED`.
- Tačan broj koji korisnik napiše samo u pitanju sada dobija napomenu da ga proveri.
- Ranije sačuvani koraci i istorija automatizacija mogu i dalje da pomenu Lead Scout.
- Izmene u React komponentama proverene su čitanjem koda, tipovima i build-om, ne testovima ponašanja.

## Sledeće

Day 80: jačanje testova (redosled redova, pravi sat, deljeni redovi, testovi za akcije iza prekidača) i ceo skup tri puta zaredom.

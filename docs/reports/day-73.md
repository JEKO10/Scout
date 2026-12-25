# Day 73: Nedeljni pregled rasta

**Status:** gotovo
**Commit:** 228d6ac na grani autopilot
**Reviewer:** PASS (u obe runde). Tri sitne ispravke posle druge runde nisu ponovo pregledane, ali su prošle testove.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nijedan email nije poslat. Nema migracije ni novih paketa.

## Šta je urađeno

Sve što korisnik vidi je iza `WEEKLY_REVIEW_ENABLED`, podrazumevano isključeno.

**1. Stranica `/review`** (link na Home i u meniju)
- Prikazuje prošlu ili tekuću nedelju, od ponedeljka do nedelje, u vremenskoj zoni korisnika.
- **Aktivnost:** pronađeni razgovori, odobreno na Home, odgovori otvoreni na X-u ili kopirani, označeno kao objavljeno. Prošla nedelja se poredi sa onom pre nje.
- **Rezultati na X-u:** objave, prikazi, reakcije i promena broja pratilaca, samo ono što je Scout već pročitao. Što nije poznato piše se kao „—“, ne kao nula.
- **Fokus za sledeću nedelju:** najviše dva koraka, po stalnim pravilima. Bez AI-ja, pa ne košta ništa.

**2. Email**
- Šablon (tekst i HTML) sa istim brojevima kao na stranici. Link za odjavu je obavezan.
- Interfejs za servis za slanje postoji, ali nijedan servis nije povezan i ništa u aplikaciji ne poziva slanje. Za to je potreban G6.

**Ispravljeno posle pregleda:**
- Fokus je u nekim slučajevima hvalio korake koji se nisu desili.
- Uvoz CSV fajla računao se kao čitanje X-a, pa je nepoznato moglo da se prikaže kao nula.
- Promena broja pratilaca mogla je da uhvati čitanje van te nedelje.

## Promenjeni fajlovi

- Novo: `app/review/page.tsx`, `services/review/weeklyReview.ts`, `db/queries/weeklyReview.ts`, `lib/review/week.ts`, `lib/review/email.ts`, `lib/email/provider.ts`, `tests/day73.test.ts`
- Linkovi i pristup: `app/dashboard/page.tsx`, `components/AppNav.tsx`, `components/AppHeader.tsx`, `proxy.ts` (stranica traži prijavu)
- Flag i statistika: `lib/features.ts`, `lib/analytics/events.ts`, `services/analytics/track.ts` (najviše jedna poseta dnevno po nalogu, bez sadržaja)
- Ostalo: `lib/growth/analyze.ts` (samo tipovi), `docs/release-runbook.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` (konačan kod) | 1113/1113, od toga 15 novih |
| `npx tsc --noEmit` (konačan kod) | bez grešaka |
| `npx eslint .` (konačan kod) | bez grešaka |
| `guard.ts build` (konačan kod) | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen |

Na konačnom kodu testovi su pokrenuti dva puta. Prvi put, uporedo sa build-om, pao je jedan stari test (`tests/day65.test.ts`, uklanjanje podataka o drugim nalozima). Taj fajl je zatim sam prošao 29/29, a ceo skup bez build-a 1113/1113. Verovatan uzrok je istovremeni build, ali to nije potvrđeno, jer poruka o grešci nije sačuvana.

## Čeka produkciju (migracije, env promenljive, flagovi)

- `WEEKLY_REVIEW_ENABLED`: opciona, bez troškova i spoljnih poziva. Upisana je u `docs/release-runbook.md`.

## Otvorena pitanja za vlasnika

1. **Pregled u pregledaču:** lokalno uključiti `WEEKLY_REVIEW_ENABLED=true` i pogledati `/review` i link na Home, i na 375px.
2. **Uključivanje:** da li da bude uključeno za prve testere? Predlog je da, posle pregleda.
3. **Email (G6):** da li želiš nedeljni email i preko kog servisa? Pre slanja treba napraviti i pristanak korisnika, stranicu za odjavu i raspored slanja. Ništa od toga još ne postoji.

## Rizici i ograničenja

- Svaki razgovor ima jedan zapis o odgovoru. Zato se odgovor računa u nedelju kada je poslednji put otvoren ili kopiran, i to piše na stranici.
- Otvoren ili kopiran odgovor ne znači da je objavljen.
- Osvežavanje čita najviše 20 objava. Ko objavljuje više od toga videće napomenu da možda nisu sve pročitane.
- Ako X vrati praznu listu objava, Scout to ne beleži, pa stranica i dalje predlaže osvežavanje.
- Promena broja pratilaca može da počne pre ponedeljka, od poslednjeg ranijeg čitanja. Datum je prikazan.
- Zona se uzima iz podešavanja obaveštenja. Ako nije podešena, koristi se UTC.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 74: statistika aktivacije i zadržavanja korisnika.

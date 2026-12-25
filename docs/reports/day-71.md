# Day 71: Brzina Approval Inbox-a

**Status:** gotovo
**Commit:** 8383872 na grani autopilot
**Reviewer:** PASS (posle 2 runde). Dve sitne ispravke posle druge runde nisu ponovo pregledane, ali su svi testovi i provere ponovo pokrenuti.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema migracije ni novih paketa. **U pregledaču ništa nije provereno**: prečice, fokus i izgled na 375px pregledani su samo u kodu.

## Šta je urađeno

Sve je iza `INBOX_SPEED_ENABLED`, podrazumevano isključeno.

**1. Prečice na tastaturi**
- J / K sledeća i prethodna kartica, A odobri, E izmeni, D odbij, U poništi, X izaberi, O otvori na X-u, C kopiraj.
- Rade samo dok je neka kartica označena (klik ili Tab), pa slučajan taster drugde na strani ne odlučuje ništa.
- Ne rade tokom kucanja ni uz Ctrl, Alt ili Cmd. Nijedna ne pokreće plaćeni AI poziv.

**2. Više nacrta odjednom**
- Kad čekaju bar dva nacrta, mogu da se izaberu i zajedno odobre ili odbiju.
- Svaki prolazi iste provere i isto učenje kao pojedinačna odluka. Ako jedan ne prođe, ostali prolaze.

**3. Poništavanje, do 10 minuta**
- Važi za objave, odgovore i razgovore. Kartica se vraća kakva je bila, zajedno sa podsetnicima koje je odluka zatvorila.
- Odluka se briše, pa Scout iz nje više ne uči na Home.
- Odbija se ako je odgovor otvoren na X-u ili kopiran, ako je objava odobrena za objavljivanje, objavljena ili promenjena u Content-u, ili ako je u drugom tabu odlučeno drugačije.

**4. „Open reply on X“**
- Link je postojao i ranije. Sada je glavno dugme posle odobravanja i otvara X-ov prozor sa upisanim odgovorom. Korisnik objavljuje sam.

**5. Odobrene kartice ne nestaju**
- Ranije je zatvaranje jedne kartice osvežavalo stranu i sklanjalo ostale odobrene, zajedno sa linkom ka X-u. Uz uključen flag ostaju dok ih korisnik ne zatvori.

**6. Telefon**
- Traka za izabrane nacrte stoji pri dnu, dugmad su visoka 44px, a pomoć za prečice je sakrivena.

## Promenjeni fajlovi

- Novo: `components/inbox/InboxQueue.tsx`, `components/inbox/speedContext.ts`, `lib/inbox/speed.ts`, `tests/day71.test.ts`
- Prikaz: `components/inbox/InboxCard.tsx`, `app/dashboard/page.tsx`, `app/globals.css`
- Server: `actions/inbox.ts`, `services/inbox/inbox.ts`, `db/queries/inbox.ts`, `db/schema.ts` (samo TypeScript tip postojeće jsonb kolone)
- Ostalo: `lib/features.ts`, `docs/release-runbook.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` (konačan kod) | 1086/1086, od toga 18 novih |
| `npx tsc --noEmit` (konačan kod) | bez grešaka |
| `npx eslint .` (konačan kod) | bez grešaka |
| `guard.ts build` (konačan kod) | uspešan |
| `drizzle-kit check` | uspešan (pre dve poslednje ispravke, koje ne diraju šemu) |
| QA u pregledaču | nije rađen |

Testovi pokrivaju server i pravila liste. Ponašanje samih React komponenti nema automatske testove.

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `INBOX_SPEED_ENABLED`: opciona, bez troškova i spoljnih poziva. Upisana je u `docs/release-runbook.md`.

## Otvorena pitanja za vlasnika

1. **Pregled u pregledaču:** lokalno uključiti `INBOX_SPEED_ENABLED=true` i na Home probati prečice, izbor više nacrta i poništavanje, i na 375px.
2. **Uključivanje za testere:** da li da se uključi posle tog pregleda? Predlog je da.

## Rizici i ograničenja

- **Objave na X-u:** Scout ne beleži na serveru kad korisnik kopira ili otvori objavu (za odgovore beleži). Dugme za poništavanje se tada sakrije, ali server to ne bi odbio.
- **Učenje iz odgovora:** ako se sačuvani profil učenja obnovi između odluke i poništavanja, trag ostaje do sledeće obnove.
- **Objavljivanje iz Scout-a (isključeno):** ako se objava odobri za objavljivanje u istom trenutku kad se odluka poništava, može da ostane nacrt sa aktivnim odobrenjem. Prozor je vrlo kratak. Treba ga zatvoriti pre uključivanja `X_PUBLISHING_ENABLED`.
- Lidovi, ideje i podsetnici ne mogu da se ponište, jer menjaju i druge strane.
- Home i dalje prikazuje najviše jednu objavu i dva odgovora, pa zajedničko odlučivanje obično obuhvata do tri nacrta.
- I dok je flag isključen, kratka poruka o uspehu nestaje 2,2 sekunde posle završetka akcije, a ne od njenog prikaza. Razlika je zanemarljiva.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 72: pregled troškova i performansi API-ja.

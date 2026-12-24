# Day 66: Spremnost za privatnu betu (faze 1–6)

**Status:** lokalni deo gotov; produkcija NO-GO
**Commit:** `6a5aa22` na `master` (lokalno, bez push-a). Autopilot podešavanje: `75f523c`.
**Datum:** 19. 12. 2026, commit 24. 12. 2026

Produkcija nije dirana. Nije bilo pravih OpenAI ni X poziva.

## Šta je urađeno

- **Nadzor:** interna upozorenja (Slack za interne naloge i `[ops-alert]` u logu) za scheduler, skeniranja, bazu, prijavu, OpenAI, X, budžete, zaglavljene zadatke, compliance poslove i Paddle webhook. Upozorenja se ne ponavljaju, najviše ih je 10 na sat i sadrže samo šifre i brojeve. `/api/health` služi za spoljnu proveru, koja nije uključena. Dodate su stranice za greške (`error`, `global-error`, `not-found`).
- **Analitika:** pregled bete na `/dev/runs`, samo za plan `internal`. `/api/events` je ograničen i validiran. Dodati su događaji `inbox_viewed` i `app_active`.
- **X compliance:** zaboravljeni poslovi se pronalaze, zaglavljeni otkazuju, a neuspeli ponavljaju. I dalje su isključeni.
- **Pravne stranice:** ažurirane kao nacrti. Podaci operatera su i dalje u uglastim zagradama.
- **Meni za betu:** Home, Opportunities, Watchlist, Content Studio.
- **Runbook:** redosled objavljivanja, rezervna kopija, vraćanje unazad i provera posle deploya su u `docs/release-runbook.md`.

## Greške koje je QA otkrio, sada ispravljene

1. Novi korisnik nije mogao da prođe prvi korak onboardinga („Welcome“). Ovo bi zaustavilo celu betu.
2. Rollback skripte za migracije 47–54 nisu brisale zapis o migraciji, pa bi je ponovna migracija preskočila.
3. Na 375px sve stranice su se prelivale u stranu (dugme naloga, Automations, Settings), a dugačke reči i linkovi su širili ekran.

## Provere

| Provera | Rezultat |
|---|---|
| Testovi (lokalni `scout_test`) | 909/909 |
| TypeScript, ESLint, `drizzle-kit check`, build sa lokalnom konfiguracijom | bez grešaka |
| Fingerprint baze | isti pre i posle, 64 tabele; isti kao Day 64, osim nove `beta_grants` |
| Migracije 54 → 46 → 54 na privremenoj lokalnoj bazi | prolaze, šema je ista |
| QA u pregledaču | svih 20 tokova na desktopu; na 375px sve stranice i glavni tokovi |

**Ograničenja QA provere:**
- Prijava je išla preko lokalne zamene za Neon Auth, a OpenAI i X su bili simulirani.
- Brisanje naloga briše sve Scout podatke, ali brisanje same prijave nije potvrđeno.
- Istek, opoziv, brisanje i većina slučajeva grešaka provereni su samo na desktopu.
- Poslednja CSS izmena, prelom dugih reči na Home karticama, nije ponovo pogledana u pregledaču.

## Čeka produkciju

- Migracije 47–54, ovim redom, pre koda. Pre deploya postojeći nalozi moraju dobiti pristup (`beta-grants.ts`).
- Vercel mora da izlaže sistemske promenljive. Cron na 5 minuta traži plan koji to dozvoljava.
- Isključeno ostaje: registracija, Competitor Intelligence, istorija trendova, X publishing, Paddle Live. O compliance poslovima odlučuje vlasnik.
- Spoljni nadzor za `/api/health` nije uključen i čeka odobrenje.

## Rizici

- Kada OpenAI padne, neuspeli pozivi ostaju obračunati po najvišoj ceni. Tester tako može da ostane bez svojih $4 bez stvarnog troška.
- Ako sesija istekne usred pisanja, nesačuvan tekst se gubi.
- Push na `master` možda sam pokreće deploy, pa se push radi tek posle migracija.
- Jedna QA komanda je u ispisu sesije prikazala lozinku lokalne Postgres baze. Preporuka je da se promeni ako se koristi još negde.

## Otvorena pitanja za vlasnika

**Pravno**
1. Puno ime ili firma operatera i registrovana adresa.
2. Emailovi za podršku, privatnost i bezbednost.
3. Rok za povraćaj novca (dani) i koliko se čuvaju rezervne kopije.
4. Merodavno pravo i sud, granica odgovornosti, pravni osnovi obrade (uz pravnika).
5. Podešavanja čuvanja i treniranja na OpenAI nalogu.

**X**

6. Da li projekat ima Batch Compliance i po kojoj ceni.
7. Da li X dozvoljava ocenjivanje potencijalnih kupaca (pravila zabranjuju „individual profiling“). Predlog: Lead Scout isključen za testere dok se ne razjasni.

**Konzole (samo pogledati)**

8. Vercel: commit u produkciji, da li push sam pokreće deploy, plan, sistemske promenljive.
9. Neon: broj primenjenih migracija (očekuje se 46).
10. OpenAI i X: limiti potrošnje i stanje kredita.

**Neon Auth**

11. Nova razvojna grana bez podataka, sa uključenim Auth: registracija zatvorena, obavezna potvrda emaila, `http://localhost:3000` u dozvoljenim adresama. Adresa ide u poseban fajl van `.env`; javiti samo putanju, ne vrednosti.

## Odluka

**NO-GO za produkciju** dok ne stignu odgovori na pitanja 1–11 i dok se ne proveri pravi Neon Auth. Svaki produkcioni korak traži izričito odobrenje vlasnika.

## Sledeće

1. Odgovori vlasnika (gate G1 u `docs/roadmap.md`).
2. Popunjene pravne stranice i provera pravog Neon Auth-a (Day 66c, 66d).
3. Nova GO/NO-GO odluka, pa rezervna kopija, migracije, pristup postojećim nalozima i deploy, uz vlasnika (G2).

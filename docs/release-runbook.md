# Scout: runbook za privatnu betu

Stanje na dan 26. 12. 2026 (Day 81). Ništa odavde još nije izvršeno na produkciji. Svaki korak označen sa **[PROD]** traži izričito odobrenje neposredno pre izvršavanja.

Uz ovaj dokument idu `docs/merge-plan.md` (kako `autopilot` ulazi u `master`) i `docs/flags.md` (svi prekidači i preporuke).

## 1. Šta se objavljuje

| | |
|---|---|
| Poslednji zabeležen deploy | `4af8954` (Day 47.3), 46 migracija. **Nije ponovo provereno.** |
| `origin/master` | `da58ab2` (Day 50) |
| Lokalni `master` | `895d5eb` (Day 66 i podešavanje autopilota), 24 commita ispred `origin/master` |
| Grana `autopilot` | Day 66b1–81, direktno nastavlja `master`. Ovo se objavljuje, posle spajanja |
| Migracije u repozitorijumu | 57 |

### Migracije koje čekaju (ovim redom)

| # | Migracija | Promena |
|---|---|---|
| 47 | `20261126185500_beta_requests` | nove tabele `beta_requests`, `public_rate_limits` |
| 48 | `20261126233928_daily_briefings` | nova tabela |
| 49 | `20261127202833_personalization` | 3 kolone u `profiles`, sa podrazumevanim vrednostima |
| 50 | `20261128194728_competitor_formats` | 1 kolona u `peer_post_stats`, može biti prazna |
| 51 | `20261129125723_autopilot` | nova tabela |
| 52 | `20261206185224_agent_tasks` | nova tabela |
| 53 | `20261218104839_trend_snapshots` | nova tabela, 2 kolone koje mogu biti prazne |
| 54 | `20261219171016_beta_grants` | nova tabela |
| 55 | `20261225121454_x_handle_cache` | nova tabela (Day 72); kod radi i bez nje dok je `SHARED_HANDLE_CACHE_ENABLED` isključen |
| 56 | `20261226232430_performance_indexes` | 2 nova indeksa, na `scout_candidates` i `leads` (Day 86); kod radi i bez njih. Dok se prave, upis u te dve tabele čeka |
| 57 | `20261227222248_quoted_post_ids` | 1 kolona u `scout_candidates`, sa podrazumevanom vrednošću (Day 90). **Kod bez nje ne radi:** čita je svako skeniranje |

Sve migracije samo dodaju: ništa se ne briše, ne preimenuje i ne menja tip. Zato **stari kod radi sa novom bazom**, ali novi kod ne radi sa starom. Redosled je uvek: migracije, pa pozivnice, pa kod.

Od Day 66 dodate su samo migracije 55, 56 i 57. Ostale (47–54) čekaju od ranije.

### Šta važi čim se kod objavi, bez prekidača

Produkcija je na Day 47.3, pa prvi put izlazi i sve od Day 48 do 66. Bez prekidača su, između ostalog: zahtev za betu (Day 48), dnevni pregled (Day 49), prilagođavanje korisniku, podrazumevano uključeno (Day 50), Autopilot i njegovi zadaci (Day 52–55), Daily Mission (Day 57) i ulaz samo sa pozivnicom (Day 65).

Posle Day 66:

- Jasnije prazne stranice (Day 68) i jedinstveno brojanje znakova za X (Day 69).
- Novi tekst na početnoj i na `/pricing` (Day 75), sa naslovom koji je vlasnik prihvatio (Day 87b).
- Bezbednosna zaglavlja (Day 76). HTTPS pravilo pregledači pamte dve godine, i posle vraćanja na staru verziju.
- Ograničenja broja zahteva po osobi (Day 76). Traže `TOKEN_ENCRYPTION_KEY`; bez njega ograničene akcije odbijaju zahtev.
- `/dev/runs` vide samo interni nalozi (Day 76).
- Nesačuvan tekst nacrta čuva se u pregledaču do 7 dana (Day 66b3).
- Rezervisan OpenAI trošak se vraća kad je sigurno da ništa nije naplaćeno (Day 66b2).
- OpenAI poziv koji ne uspe ponavlja se jednom umesto dva puta, odgovor pri ocenjivanju ima najviše 5.000 tokena, a procene troška su ispravljene (Day 87b).
- Scout čeka OpenAI najviše 80 sekundi po pokušaju, a 140 kad pravi Brain, umesto 10 minuta (Day 91). Zato onboarding i `/dashboard/overview` traže od Vercela do 300 sekundi po zahtevu.
- Zajednička kopija tuđih objava briše se najkasnije 30 dana od objavljivanja. Prvo čišćenje posle deploya zato briše i stare kopije, do 1.000 po prolazu. Uklanjanje objave uklanja i njene citate, a brisanje naloga i zahtev za betu (Day 90).
- Dopunjena Politika privatnosti (Day 70 i 72).

## 2. Zamke

1. **Push može sam da pokrene deploy.** Ako je Vercel povezan sa `master`, push pre migracija pušta kod bez baze. Zato se push radi tek posle koraka 4.4, osim ako je automatski deploy isključen.
2. **`.env` sadrži produkcioni `DATABASE_URL`.** Komande za bazu odbijaju da rade dok se cilj ne imenuje kroz `SCOUT_DB_TARGET`. Izuzetak je `backup.ts create`: samo čita, ali čita bazu na koju `DATABASE_URL` pokazuje. Uvek pogledaj red `Database: …` koji ispiše.
3. **Bez pozivnice niko ne ulazi, ni vlasnik.** Nalozi koji već postoje moraju da dobiju pristup pre nego što novi kod proradi.
4. **Vercel mora da izlaže sistemske promenljive** (`VERCEL`, `VERCEL_DEPLOYMENT_ID`). Bez njih aplikacija odbija bazu.
5. **Cron na 5 minuta** (`vercel.json`) traži Vercel plan koji to dozvoljava.
6. **Svaka promena promenljive u Vercelu važi tek od novog deploya.** Zato se sve podešava pre koraka 4.5.
7. **Probni (Preview) deploy može da dirne produkcionu bazu.** Grana `autopilot` je već na GitHub-u, a Vercel podrazumevano pravi Preview deploy za svaku granu. Scout tamo ne razlikuje Preview od produkcije (`db/guard.ts` gleda samo da li je na Vercelu). Ako Preview okruženje ima produkcioni `DATABASE_URL`, novi kod već može da radi nad starom bazom. Provera je u odeljku 3.
8. **Stari kod ne zna za nove prekidače.** Vraćanje na verziju iz produkcije (Day 47.3) ponovo uključuje Lead Scout i poređenje naloga, šta god da piše u Vercelu.

## 3. Provere pre početka (samo čitanje)

Vlasnik proverava u konzolama:

- [ ] **Vercel**: koji commit je trenutno u produkciji; da li push na `master` sam pokreće deploy; plan i cron; uključen „Automatically expose System Environment Variables“
- [ ] **Vercel, trajanje zahteva** (Function Max Duration): podrazumevana vrednost projekta bar 180 sekundi, a plan mora da dozvoli 300. Podrazumevanu vrednost koriste sve strane osim onboardinga, `/dashboard/overview` i `/autopilot`; ako je kraća, Vercel prekida poziv pre nego što Scout stigne da pokuša ponovo (Day 91). Celo skeniranje dok OpenAI ne odgovara može da traje i duže od toga, pa ga Vercel tada i dalje može prekinuti
- [ ] **Vercel, Preview okruženje**: da li postoje deployi grane `autopilot`; `DATABASE_URL` za Preview ne sme da bude produkcioni. Najsigurnije je da ga Preview uopšte nema
- [ ] **Neon**: broj redova u `drizzle.__drizzle_migrations` (očekuje se 46); dužina istorije za oporavak (point-in-time restore)
- [ ] **Neon Auth**: verzija; registracija zatvorena; potvrda emaila obavezna; produkcioni domen i callback adrese; da li korisnik može sam da obriše prijavu (`deleteUser`); kako administrator pravi korisnika
- [ ] **OpenAI**: mesečni limit projekta i upozorenja
- [ ] **X**: stanje kredita; limit potrošnje; da li projekat ima Batch Compliance i po kojoj ceni. Dok se to ne reši, deploy čeka (`docs/owner-decisions.md`, A7)
- [ ] **Domen**: `APP_URL` je tačna produkciona adresa
- [ ] **Pravne stranice**: popunjeni svi podaci u uglastim zagradama

### Promenljive u Vercelu

Sve se podešava pre koraka 4.5, ovim redom. Šta koji prekidač radi, koliko košta i zašto je takva preporuka: `docs/flags.md`.

**1. Obavezne:** `DATABASE_URL`, `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET`, `TOKEN_ENCRYPTION_KEY`, `CRON_SECRET`, `APP_URL`, `OPENAI_API_KEY`, `X_BEARER_TOKEN`, `OPENAI_DAILY_USD_LIMIT` (preporuka do 5), `SCOUT_X_DAILY_POST_READ_LIMIT`.

**2. Moraju ostati isključene** (bez vrednosti ili `false`). Već su postojale: `NEXT_PUBLIC_REGISTRATION_OPEN`, `COMPETITOR_INTELLIGENCE_ENABLED`, `TREND_HISTORY_ENABLED`, `X_PUBLISHING_ENABLED`, `INBOX_AUTO_PREPARE_ENABLED`, `PEER_REFRESH_ENABLED`. Nove posle Day 66: `LEAD_SCOUT_ENABLED` (Day 66b1), `PADDLE_LIVE_ENABLED` i `FOUNDING_PLAN_ENABLED` (Day 67), `CONTENT_QUALITY_AI_CHECK_ENABLED` (Day 69).

**3. Nove posle Day 66, po tvojoj odluci.** Sve su podrazumevano isključene, pa ne moraju ni da se upišu.

| Dan | Promenljiva | Predlog za prve testere |
|---|---|---|
| 68 | `FIRST_RUN_GUIDE_ENABLED` | `true`, posle pregleda u pregledaču |
| 69 | `CONTENT_QUALITY_GATE_ENABLED` | `true`, posle pregleda u pregledaču |
| 70 | `STYLE_LEARNING_ENABLED` | isključeno do G3 |
| 71 | `INBOX_SPEED_ENABLED` | `true`, posle pregleda u pregledaču |
| 72 | `SHARED_HANDLE_CACHE_ENABLED` | `true`; migracija 55 je do tada primenjena (korak 4.3) |
| 72 | `LIGHT_MODEL_ENABLED`, `OPENAI_LIGHT_MODEL` | isključeno do G3 |
| 73 | `WEEKLY_REVIEW_ENABLED` | `true`, posle pregleda u pregledaču |
| 75 | `FOUNDING_SECTION_ENABLED` | isključeno dok nema cene |
| 76 | `CSP_ENFORCED` | isključeno do provere sa otvorenom konzolom |
| 77 | `INSTAGRAM_WAITLIST_ENABLED` | isključeno |
| 78 | `HOOK_GENERATOR_ENABLED` | isključeno do G3 |
| P2 | `CONTENT_REPURPOSING_ENABLED` | isključeno do G3 i rečenice u Privacy Policy |
| P3 | `VIDEO_SCRIPT_ENABLED` | isključeno do G3 i rečenice u Privacy Policy |

`NEXT_PUBLIC_PADDLE_FOUNDING_PRICE_ID` (Day 67) se sada ne upisuje. Kad founding plan jednom bude prodat, mora da ostane upisana.

**4. Starije, da se potvrdi šta sada piše:**

- `SCOUT_TEST_MODE`: predlog `true`.
- `OPENAI_SCORING_REASONING_EFFORT`: prazno ili `low`. `default` poskupljuje ocenjivanje za oko 70% (mereno na 40 objava, po 3 prolaza).
- `SCOUT_SCORING_STRATEGY`: prazno ili `baseline`.
- `X_OAUTH_ENABLED`: ako je `true`, moraju da postoje `X_CLIENT_ID` i `X_CLIENT_SECRET`, a callback adresa u X konzoli mora da bude `APP_URL` + `/api/x/oauth/callback`.
- `X_ANALYTICS_AUTO_ENABLED`, `AUTOMATIONS_KILL_SWITCH`, `X_PUBLISHING_PAUSED`: isključeno.
- `X_COMPLIANCE_JOBS_ENABLED`: uključuje se tek kada su potvrđeni pristup i cena.
- `SLACK_CLIENT_ID` i `SLACK_CLIENT_SECRET`: bez njih nema povezivanja Slacka, pa ni upozorenja na Slack iz odeljka 6. U log se i dalje upisuju.

**5. Provera** (fajl van repozitorijuma, obrisati ga posle):

```powershell
npx tsx scripts/ops/check-deploy-config.ts --from "D:/secure/prod.env"
```

Redovi `FAIL` zaustavljaju deploy. Redovi `note` pokazuju stanje svakog prekidača i preporuku; pročitaj ih sve. „neither "true" nor "false"“ znači da je vrednost pogrešno upisana, pa se računa kao isključena.

## 4. Objavljivanje

Komande su za PowerShell. Posle svakog koraka: ako rezultat nije očekivan, stani.

**4.1 Spajanje i poslednja lokalna provera.** Spoji `autopilot` u lokalni `master` po `docs/merge-plan.md`, bez push-a. Na `master`: `npm test`, `npx tsc --noEmit`, `npx eslint .`, `npx drizzle-kit check`, `npx tsx scripts/autopilot/guard.ts build`. Radno stablo čisto, commit zapisan.

Običan `npx next build` ovde ne koristi: `.env` pokazuje na produkciju, pa Scout odbija bazu.

**4.2 [PROD] Rezervna kopija.** Potreban je `BACKUP_ENCRYPTION_KEY` iz menadžera lozinki.

```powershell
npx tsx scripts/ops/backup.ts create --dir "D:/secure/scout-backups"
npx tsx scripts/ops/backup.ts verify --file "<fajl>" --live
```

Mora da piše `Database: production` i da se svi brojevi redova slažu. Zabeleži i vreme (UTC), zbog Neon oporavka na tačku u vremenu. Druga, brža kopija: nova grana (branch) u Neon konzoli.

**4.3 [PROD] Migracije.** Izvršava se samo ako je u koraku 3 potvrđeno tačno 46 primenjenih.

```powershell
$env:SCOUT_DB_TARGET = "production"
npx drizzle-kit migrate
Remove-Item Env:SCOUT_DB_TARGET
```

Posle: 57 redova u `drizzle.__drizzle_migrations`; stara verzija aplikacije i dalje radi. Ako je primenjenih bilo koji drugi broj osim 46, stani i uporedi imena.

**4.4 [PROD] Pristup za postojeće naloge.** Komande sa `--confirm` pišu u bazu; bez njega samo kažu šta bi uradile.

```powershell
$env:SCOUT_DB_TARGET = "production"
npx tsx --conditions react-server scripts/ops/beta-grants.ts missing
npx tsx --conditions react-server scripts/ops/beta-grants.ts account --email <email> --profile <id> --by <ko> --confirm
npx tsx --conditions react-server scripts/ops/beta-grants.ts missing
Remove-Item Env:SCOUT_DB_TARGET
```

Vlasnikov nalog ide prvi. Nalozi koji ne treba da uđu ostaju na spisku namerno.

**4.5 [PROD] Kod.** Pre toga: promenljive iz odeljka 3 su upisane i provera konfiguracije ne prijavljuje `FAIL`. Zatim push na `master` (ili ručni deploy istog commita). Build mora proći bez greške.

**4.6 Provera uživo, sa vlasnikovim nalogom:**

- [ ] `/api/health` daje 200 najkasnije 10 minuta posle deploya (dokazuje i bazu i scheduler)
- [ ] prijava radi; `/auth/sign-up` je zatvoren
- [ ] `/dashboard`, `/opportunities`, `/studio`, `/account/settings` se otvaraju
- [ ] `/competitors`, `/leads` i `/crm` daju „page not found“; u meniju nema Lead Scouta
- [ ] `/review` se otvara ako je `WEEKLY_REVIEW_ENABLED` uključen, inače „page not found“
- [ ] svaki prekidač uključen u odeljku 3 zaista se vidi na svojoj stranici
- [ ] `/` i `/pricing` prikazuju novi tekst; kupovina nije moguća
- [ ] prijava i Settings rade sa otvorenom konzolom pregledača; zapiši poruke „Content Security Policy“ (samo prijavljuju, ništa ne blokiraju)
- [ ] `/dev/runs` prikazuje Private beta pregled samo internom nalogu
- [ ] nalog bez pozivnice završava na `/no-access`
- [ ] u Vercel logu nema `[ops-alert]` poruka

Prvo skeniranje i prvi odgovor troše pravi novac: tek uz posebno odobrenje.

## 5. Vraćanje unazad

Redosled: **prvo kod, baza samo ako mora**.

1. **Kod:** u Vercelu vrati prethodni deploy (Instant Rollback). Baza sa 57 migracija mu ne smeta.
   Pazi: verzija pre Day 65 ne zna za pozivnice i opozive. Registracija ostaje zatvorena, ali opozvan korisnik bi opet mogao da uđe. Takav nalog prvo blokiraj u Neon Auth.
   Ista verzija ne zna ni za `LEAD_SCOUT_ENABLED` i `COMPETITOR_INTELLIGENCE_ENABLED`: Lead Scout i poređenje naloga ponovo rade, a skeniranja mogu da troše na proveru kupaca. Zato je to rešenje za kratko vreme. Ako je problem u jednoj novoj funkciji, bolje je isključiti njen prekidač i ponovo objaviti isti kod.
2. **Baza, samo uz odobrenje:** skripte su u `drizzle/rollbacks/`, pokreću se od 57 unazad. One **brišu tabele sa podacima** (pozivnice, zadaci, planovi), zato prvo nova rezervna kopija. Pre toga mora da radi kod koji te tabele ne koristi.
3. **Oštećeni podaci:** Neon oporavak na vreme zabeleženo u 4.2, ili `backup.ts restore` pa `load` u praznu bazu sa primenjenim migracijama. Ne učitavaj preko postojećih podataka.

**Hitno zaustavljanje bez deploya:** `beta-grants.ts revoke` zatvara jednog korisnika. Za sve odjednom: limit potrošnje na nuli u OpenAI i X konzoli. Promene `OPENAI_DAILY_USD_LIMIT` i `AUTOMATIONS_KILL_SWITCH` u Vercelu važe tek od sledećeg deploya.

## 6. Nadzor

Scout sam šalje interna upozorenja na Slack nalozima sa planom `internal`, najviše 10 na sat, i upisuje `[ops-alert] …` u log. Poruke sadrže samo šifre i brojeve.

Ono što ne može sam da javi: da su scheduler ili baza potpuno stali. Za to treba spoljna provera adrese `/api/health` na 5 minuta, sa upozorenjem kada ne vrati 200. **Nije uključena; izbor servisa čeka odobrenje.**

## 7. Pozivanje testera [PROD]

1. Administrator napravi nalog u Neon Auth (registracija ostaje zatvorena).
2. `beta-grants.ts invite --email <email> --days 30 --by <ko> --confirm`
3. Tester potvrdi email, pa se prijavi. Pozivnica se veže za potvrđeni email.
4. Prvih dana najviše 2 do 3 testera. Posle prvog skeniranja svakog testera pogledaj `/dev/runs`: potrošnja, neuspela skeniranja, gde su stali.

Opoziv deluje na sledeći zahtev korisnika i zaustavlja skeniranja, nacrte i automatizacije.

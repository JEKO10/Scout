# Scout: runbook za privatnu betu

Stanje na dan 19. 12. 2026. Ništa odavde još nije izvršeno na produkciji. Svaki korak označen sa **[PROD]** traži izričito odobrenje neposredno pre izvršavanja.

## 1. Šta se objavljuje

| | |
|---|---|
| Poslednji zabeležen deploy | `4af8954` (Day 47.3), 46 migracija. **Nije ponovo provereno.** |
| `origin/master` | `da58ab2` (Day 50) |
| Lokalni `master` | `3e2483a` (Day 65) + Day 66 (čeka odobrenje za commit) |
| Migracije u repozitorijumu | 55 |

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

Sve migracije samo dodaju: ništa se ne briše, ne preimenuje i ne menja tip. Zato **stari kod radi sa novom bazom**, ali novi kod ne radi sa starom. Redosled je uvek: migracije, pa pozivnice, pa kod.

## 2. Zamke

1. **Push može sam da pokrene deploy.** Ako je Vercel povezan sa `master`, push pre migracija pušta kod bez baze. Zato se push radi tek posle koraka 4.4, osim ako je automatski deploy isključen.
2. **`.env` sadrži produkcioni `DATABASE_URL`.** Komande za bazu odbijaju da rade dok se cilj ne imenuje kroz `SCOUT_DB_TARGET`. Izuzetak je `backup.ts create`: samo čita, ali čita bazu na koju `DATABASE_URL` pokazuje. Uvek pogledaj red `Database: …` koji ispiše.
3. **Bez pozivnice niko ne ulazi, ni vlasnik.** Nalozi koji već postoje moraju da dobiju pristup pre nego što novi kod proradi.
4. **Vercel mora da izlaže sistemske promenljive** (`VERCEL`, `VERCEL_DEPLOYMENT_ID`). Bez njih aplikacija odbija bazu.
5. **Cron na 5 minuta** (`vercel.json`) traži Vercel plan koji to dozvoljava.
6. Opcije čije ime počinje sa `NEXT_PUBLIC_` upisuju se pri buildu: promena traži novi deploy.

## 3. Provere pre početka (samo čitanje)

Vlasnik proverava u konzolama:

- [ ] **Vercel**: koji commit je trenutno u produkciji; da li push na `master` sam pokreće deploy; plan i cron; uključen „Automatically expose System Environment Variables“
- [ ] **Neon**: broj redova u `drizzle.__drizzle_migrations` (očekuje se 46); dužina istorije za oporavak (point-in-time restore)
- [ ] **Neon Auth**: verzija; registracija zatvorena; potvrda emaila obavezna; produkcioni domen i callback adrese; da li korisnik može sam da obriše prijavu (`deleteUser`); kako administrator pravi korisnika
- [ ] **OpenAI**: mesečni limit projekta i upozorenja
- [ ] **X**: stanje kredita; limit potrošnje; da li projekat ima Batch Compliance i po kojoj ceni
- [ ] **Domen**: `APP_URL` je tačna produkciona adresa
- [ ] **Pravne stranice**: popunjeni svi podaci u uglastim zagradama

### Promenljive u Vercelu

Obavezne: `DATABASE_URL`, `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET`, `TOKEN_ENCRYPTION_KEY`, `CRON_SECRET`, `APP_URL`, `OPENAI_API_KEY`, `X_BEARER_TOKEN`, `OPENAI_DAILY_USD_LIMIT` (preporuka do 5), `SCOUT_X_DAILY_POST_READ_LIMIT`.

Moraju ostati isključene (bez vrednosti ili `false`): `NEXT_PUBLIC_REGISTRATION_OPEN`, `COMPETITOR_INTELLIGENCE_ENABLED`, `TREND_HISTORY_ENABLED`, `LEAD_SCOUT_ENABLED` (Day 66b1), `X_PUBLISHING_ENABLED`, `INBOX_AUTO_PREPARE_ENABLED`, `PEER_REFRESH_ENABLED`, `PADDLE_LIVE_ENABLED`, `FOUNDING_PLAN_ENABLED` (Day 67), `CONTENT_QUALITY_AI_CHECK_ENABLED` (Day 69, AI provera nacrta na klik, troši budžet za pisanje). Paddle Live se ne podešava.

Po odluci vlasnika: `FIRST_RUN_GUIDE_ENABLED` (Day 68, lista prvih koraka i primer misije). Podrazumevano je isključena. Nema troškova ni poziva ka X-u ili OpenAI-ju, pa sme da bude `true` u beti posle pregleda u pregledaču.

Takođe po odluci vlasnika: `CONTENT_QUALITY_GATE_ENABLED` (Day 69, provera nacrta pravilima). Podrazumevano je isključena. Nema troškova ni poziva ka X-u ili OpenAI-ju, pa sme da bude `true` u beti posle pregleda u pregledaču.

Takođe po odluci vlasnika: `STYLE_LEARNING_ENABLED` (Day 70, učenje stila iz odobravanja, izmena i odbijanja, i primena naučenog u odgovorima). Podrazumevano je isključena. Nema novih poziva ka OpenAI-ju ni X-u, ali menja prompt za odgovore, a to sa pravim modelom nije provereno (G3).

Takođe po odluci vlasnika: `INBOX_SPEED_ENABLED` (Day 71, prečice na tastaturi, odlučivanje o više nacrta odjednom i poništavanje odluke na Home). Podrazumevano je isključena. Nema troškova ni poziva ka X-u ili OpenAI-ju, i ništa ne objavljuje, pa sme da bude `true` u beti posle pregleda u pregledaču.

Takođe po odluci vlasnika: `WEEKLY_REVIEW_ENABLED` (Day 73, stranica `/review` sa nedeljnim pregledom i linkovi ka njoj). Podrazumevano je isključena. Koristi samo sačuvane podatke, bez poziva ka X-u ili OpenAI-ju, i ne šalje email, pa sme da bude `true` u beti posle pregleda u pregledaču.

Takođe po odluci vlasnika: `HOOK_GENERATOR_ENABLED` (Day 78, predlozi prvih rečenica u Content Studiju, za temu ili za trend). Podrazumevano je isključena. Svaki klik je jedan plaćen poziv ka OpenAI-ju iz budžeta za pisanje, a kvalitet sa pravim modelom nije proveren (G3). Ne poziva X i ne koristi istoriju trendova.

Takođe po odluci vlasnika: `CONTENT_REPURPOSING_ENABLED` (P2, prototip: korisnikov tekst ili nacrt postaje objave, thread ili opis za Instagram). Podrazumevano je isključena. Svaki klik je jedan plaćen poziv ka OpenAI-ju iz budžeta za pisanje, a kvalitet sa pravim modelom nije proveren (G3). Ne poziva X ni Instagram i ne čuva nalepljeni tekst. Pre uključivanja: rečenica u Privacy Policy da se nalepljeni tekst šalje OpenAI-ju.

Takođe po odluci vlasnika: `VIDEO_SCRIPT_ENABLED` (P3, prototip: tema, korisnikov tekst ili nacrt postaje scenario i storyboard za kratak video). Podrazumevano je isključena. Svaki klik je jedan plaćen poziv ka OpenAI-ju iz budžeta za pisanje, a kvalitet sa pravim modelom nije proveren (G3). Pravi samo tekst, ne sliku, glas ni video, i ne čuva ni unos ni scenario. Pre uključivanja: ista rečenica u Privacy Policy kao za `CONTENT_REPURPOSING_ENABLED`.

Takođe po odluci vlasnika, obe iz Day 72 i podrazumevano isključene (detalji u `docs/cost-model.md`):

- `SHARED_HANDLE_CACHE_ENABLED`: odgovor X-a na proveru naloga čuva se 24 sata u bazi, pa se isti nalog u tom roku ne plaća ponovo. Traži migraciju 55.
- `LIGHT_MODEL_ENABLED` (model: `OPENAI_LIGHT_MODEL`, podrazumevano `gpt-5.4-mini`): manji model samo za predloge ključnih reči i profila kupca, koje korisnik ionako pregleda. Pre uključivanja potvrditi cenu modela i probati ga sa pravim pozivom (G3).

Proveriti i `OPENAI_SCORING_REASONING_EFFORT`: treba da bude bez vrednosti ili `low`. Vrednost `default` poskupljuje ocenjivanje objava za oko 70% (mereno na 40 objava, po 3 prolaza).

Takođe po odluci vlasnika: `INSTAGRAM_WAITLIST_ENABLED` (Day 77, pitanje na početnoj da li bi neko koristio Scout za Instagram; broji klikove). Podrazumevano je isključena, čita se pri buildu. `NEXT_PUBLIC_REGISTRATION_OPEN` se uključuje samo pri javnom lansiranju, po `docs/launch-checklist.md`.

Posebna odluka: `X_COMPLIANCE_JOBS_ENABLED`. Uključuje se tek kada su potvrđeni pristup i cena.

Provera (fajl van repozitorijuma, obrisati ga posle):

```powershell
npx tsx scripts/ops/check-deploy-config.ts --from "D:/secure/prod.env"
```

## 4. Objavljivanje

Komande su za PowerShell. Posle svakog koraka: ako rezultat nije očekivan, stani.

**4.1 Poslednja lokalna provera.** `npm test`, `npx tsc --noEmit`, `npx eslint .`, `npx drizzle-kit check`, `npx next build`. Radno stablo čisto, commit zapisan.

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

Posle: 55 redova u `drizzle.__drizzle_migrations`; stara verzija aplikacije i dalje radi. Ako je primenjenih bilo koji drugi broj osim 46, stani i uporedi imena.

**4.4 [PROD] Pristup za postojeće naloge.** Komande sa `--confirm` pišu u bazu; bez njega samo kažu šta bi uradile.

```powershell
$env:SCOUT_DB_TARGET = "production"
npx tsx --conditions react-server scripts/ops/beta-grants.ts missing
npx tsx --conditions react-server scripts/ops/beta-grants.ts account --email <email> --profile <id> --by <ko> --confirm
npx tsx --conditions react-server scripts/ops/beta-grants.ts missing
Remove-Item Env:SCOUT_DB_TARGET
```

Vlasnikov nalog ide prvi. Nalozi koji ne treba da uđu ostaju na spisku namerno.

**4.5 [PROD] Kod.** Push na `master` (ili ručni deploy istog commita). Build mora proći bez greške.

**4.6 Provera uživo, sa vlasnikovim nalogom:**

- [ ] `/api/health` daje 200 najkasnije 10 minuta posle deploya (dokazuje i bazu i scheduler)
- [ ] prijava radi; `/auth/sign-up` je zatvoren
- [ ] `/dashboard`, `/opportunities`, `/studio`, `/account/settings` se otvaraju
- [ ] `/competitors` daje „page not found“
- [ ] `/dev/runs` prikazuje Private beta pregled samo internom nalogu
- [ ] nalog bez pozivnice završava na `/no-access`
- [ ] u Vercel logu nema `[ops-alert]` poruka

Prvo skeniranje i prvi odgovor troše pravi novac: tek uz posebno odobrenje.

## 5. Vraćanje unazad

Redosled: **prvo kod, baza samo ako mora**.

1. **Kod:** u Vercelu vrati prethodni deploy (Instant Rollback). Baza sa 55 migracija mu ne smeta.
   Pazi: verzija pre Day 65 ne zna za pozivnice i opozive. Registracija ostaje zatvorena, ali opozvan korisnik bi opet mogao da uđe. Takav nalog prvo blokiraj u Neon Auth.
2. **Baza, samo uz odobrenje:** skripte su u `drizzle/rollbacks/`, pokreću se od 55 unazad. One **brišu tabele sa podacima** (pozivnice, zadaci, planovi), zato prvo nova rezervna kopija. Pre toga mora da radi kod koji te tabele ne koristi.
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

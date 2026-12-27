# Scout: spajanje grane `autopilot` u `master`

Napisano na Day 81 (26. 12. 2026). Ništa nije spojeno. Spajanje i push radi vlasnik.

## 1. Ukratko

- `autopilot` direktno nastavlja `master`: `master` nema nijedan commit koji `autopilot` nema. Zato konflikata nema, dok god na `master` ništa ne dodaš.
- Samo spajanje je lokalno i ne dira produkciju. **Produkciju dira push na `master`**, jer može sam da pokrene deploy. Push ide tek posle migracija i pristupa za postojeće naloge (runbook, 4.2–4.4).
- Push nosi i starije commite: `origin/master` je na Day 50, pa se objavljuje sve od Day 51 naovamo.

## 2. Šta dolazi

Stanje na commitu `f1da939` (Day 80), pre commita za Day 81:

| | `master` → `autopilot` | `origin/master` → `autopilot` |
|---|---|---|
| Commiti | 63 | 87 (24 sa lokalnog `master` + 63) |
| Fajlovi | 257 | 430 |
| Migracije | 1 (55) | 6 (50–55) |
| Nove npm zavisnosti | nijedna | `pg`, `@types/pg`; `better-auth` i `zod` zaključani na ispravljene verzije |

Produkcija, po poslednjem zabeleženom deployu (`4af8954`, 46 migracija), nema ni Day 48–50, pa tamo čeka 11 migracija (47–57; poslednje dve su dodate na Day 86 i 90, posle ove tabele). Spisak je u runbook-u, odeljak 1.

Trenutne brojeve daju:

```powershell
git rev-list --count master..autopilot
git rev-list --count autopilot..master   # mora biti 0
git diff --shortstat master..autopilot
```

### Po danima

| Dan | Šta | Prekidač |
|---|---|---|
| 66b1 | Lead Scout isključen za betu | `LEAD_SCOUT_ENABLED` |
| 66b2 | Rezervisan OpenAI trošak vraća se kad sigurno ništa nije naplaćeno | nema |
| 66b3 | Čuvanje nesačuvanog teksta u pregledaču; tekst nacrta ne ide u log | nema |
| 67 | Founding plan, prelazak sa bete na plaćeni plan, zaseban prekidač za pravu naplatu | `FOUNDING_PLAN_ENABLED`, `PADDLE_LIVE_ENABLED` |
| 68 | Prvi koraci i primer misije | `FIRST_RUN_GUIDE_ENABLED`; jasnije prazne stranice nemaju prekidač |
| 69 | Provera kvaliteta nacrta | `CONTENT_QUALITY_GATE_ENABLED`, `CONTENT_QUALITY_AI_CHECK_ENABLED` |
| 70 | Učenje stila | `STYLE_LEARNING_ENABLED` |
| 71 | Brži rad na Home | `INBOX_SPEED_ENABLED` |
| 72 | Pregled troškova, keš naloga, manji model. **Migracija 55** | `SHARED_HANDLE_CACHE_ENABLED`, `LIGHT_MODEL_ENABLED` |
| 73 | Nedeljni pregled | `WEEKLY_REVIEW_ENABLED` |
| 74 | Brojevi bete na `/dev/runs` | nema, samo interni nalozi |
| 75 | Nova početna i `/pricing` | nema; founding sekcija: `FOUNDING_SECTION_ENABLED` |
| 76 | Zaglavlja, ograničenja, testovi pristupa | nema; blokiranje: `CSP_ENFORCED` |
| 77 | Otvorena registracija i pitanje o Instagramu | `NEXT_PUBLIC_REGISTRATION_OPEN`, `INSTAGRAM_WAITLIST_ENABLED` |
| 78 | Predlozi prvih rečenica | `HOOK_GENERATOR_ENABLED` |
| P1, P4 | Samo dokumenti | – |
| P2 | Prerada sopstvenog teksta | `CONTENT_REPURPOSING_ENABLED` |
| P3 | Scenario za video | `VIDEO_SCRIPT_ENABLED` |
| 79 | Ispravke sitnica iz ranijih izveštaja | uglavnom nema |
| 80 | Samo testovi | – |
| 81 | Dokumenti za objavu i provera konfiguracije | – |
| 86 | Brže čitanje baze i manje JavaScript-a po strani. **Migracija 56** | nema |
| 87b | Prihvaćene odluke: novi naslov, manji najduži odgovor pri ocenjivanju, tačnije procene troška, jedno ponavljanje OpenAI poziva umesto dva | nema |
| 90 | Brisanje: rok i za zajedničku kopiju objava, citati i CSV uvoz pri uklanjanju, zahtev za betu pri brisanju naloga. **Migracija 57** | nema |

Svi prekidači su podrazumevano isključeni. Opisi i preporuke su u `docs/flags.md`.

## 3. Rizici

| Rizik | Šta ga smanjuje |
|---|---|
| Push na `master` objavi kod pre migracija, pa stranice koje traže nove tabele ne rade | Push tek posle runbook-a 4.4, ili privremeno isključen automatski deploy u Vercelu |
| Grana `autopilot` je već na GitHub-u. Vercel je možda napravio Preview deploy sa produkcionom bazom | Runbook, zamka 7. Proveri pre svega ostalog |
| Objavljuje se mnogo odjednom (Day 48–81), pa je teže naći uzrok greške | Prvo samo vlasnikov nalog, pa 2–3 testera. Nove funkcije uključivati jednu po jednu |
| Deo izmena nema prekidač | Spisak je u runbook-u, odeljak 1 |
| Vraćanje na staru verziju ponovo uključuje Lead Scout | Runbook, odeljak 5 |
| Većina ekrana nije pogledana u pregledaču; pravi OpenAI, X, Neon Auth i Paddle nisu isprobani posle ovih izmena | Pregled iz odeljka 4, korak 1, i provera uživo (runbook, 4.6) |
| Zaključavanje nacrta provereno je samo na lokalnom Postgresu, ne preko Neon drajvera (Day 79) | Odobri i poništi jedan nacrt vlasnikovim nalogom pre testera |

## 4. Koraci za vlasnika

**1. Odluke pre spajanja**

- [x] Naslov na početnoj: prihvaćen (A1) i u kodu od Day 87b. Pojavljuje se čim se kod objavi
- [ ] Zakrpa u `app/auth/[path]/page.tsx` (Day 76, pitanje 2). Autopilot je ne može commit-ovati. Commit-uj je ručno na grani `autopilot`, posle koraka 2 a pre koraka 3, ne na `master`: commit na `master` bi sprečio `--ff-only`
- [ ] `npx tsx scripts/scan-secrets.ts` i `npm audit --omit=dev` (Day 76, pitanje 1). Skener pokreni odmah: istorija je već na GitHub-u, na grani `autopilot`. Ako nađe pravu tajnu, zameni taj ključ; odlaganje push-a ne pomaže
- [ ] Pravne stranice (G1, Day 66c)
- [ ] Pregled u pregledaču, i na 375px: Home, Opportunities, Studio, `/pricing`, `/`

**2. Zaustavi autopilot.** Napravi fajl `.autopilot\STOP` i sačekaj da se tekući ciklus završi.

**3. Proveri stanje**

```powershell
git switch autopilot
git status --short                       # mora biti prazno
git fetch origin
git rev-list --count autopilot..master   # mora biti 0
git rev-list --count master..origin/master   # mora biti 0
```

Ako neki od brojeva nije 0, stani: neko je dodao commite na `master`, pa opis iz odeljka 1 više ne važi.

**4. Spoji lokalno, bez push-a**

```powershell
git tag pre-autopilot-merge master
git switch master
git merge --ff-only autopilot
npm ci
```

`--ff-only` odbija spajanje ako grane nisu u pravoj liniji, umesto da napravi neočekivan commit. Oznaka `pre-autopilot-merge` pamti gde je `master` bio.

**5. Provere na `master`** (runbook, 4.1)

```powershell
npm test
npx tsc --noEmit
npx eslint .
npx drizzle-kit check
npx tsx scripts/autopilot/guard.ts build
```

**6. Dalje po runbook-u:** rezervna kopija (4.2), migracije (4.3), pristup za postojeće naloge (4.4), pa tek onda push:

```powershell
git push origin master
```

**7. Posle uspešne objave.** `master` i `autopilot` su na istom commitu, pa autopilot može da nastavi: obriši `.autopilot\STOP` i pokreni `scripts\autopilot.ps1`. Ako si posle spajanja nešto dodao na `master`, prvo to prenesi:

```powershell
git switch autopilot
git merge --ff-only master
```

## 5. Ako se predomisliš

- **Pre push-a:** `master` može da se vrati na oznaku. To briše sve što je posle nje dodato samo na `master`, zato prvo pogledaj `git log autopilot..master`; mora biti prazno. Zatim `git switch autopilot` i `git branch -f master pre-autopilot-merge`.
- **Posle push-a:** ne vraćaj istoriju. Koristi Instant Rollback u Vercelu (runbook, odeljak 5).

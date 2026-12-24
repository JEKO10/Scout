# Pregled autopilot podešavanja

Pregled od 24. 12. 2026, napravljen posle commita `75f523c` („Add autopilot setup“). Pregledani su `docs/AUTOPILOT.md`, `docs/roadmap.md`, `.claude/agents/day-reviewer.md`, `.claude/settings.json` i `scripts/autopilot.ps1`, u odnosu na postojeći kod, testove i zaštite iz Day 64–66.

Ništa od ovoga još nije ispravljeno.

## Ovo blokira rad

### 1. Build ne prolazi

`npx next build`, pokrenut tačno kako ga autopilot poziva, pada sa porukom:

> Refusing to start sign-in: NEON_AUTH_BASE_URL is production's sign-in server.

To je namerna zaštita iz Day 64: `.env` pokazuje na produkciju. Korak 6 protokola dozvoljava commit samo kada sve provere prođu, pa **nijedan ciklus ne može da se završi**.

**Predlog:** mala skripta koja pokreće build sa lokalnom bazom (`scout_test`) i lažnom adresom za prijavu, bez izmene `.env`. Skripta se dodaje u dozvoljene komande, a korak 6 u `AUTOPILOT.md` se upućuje na nju.

### 2. Nove migracije ne mogu na `scout_test`

`drizzle-kit migrate` traži da se uz komandu navedu baza (`DATABASE_URL`) i `SCOUT_DB_TARGET=local-test`, a to nije na listi dozvoljenih. Pravilo 5 traži i proveru vraćanja migracije, za šta treba `psql`, koji takođe nije dozvoljen. Svaki zadatak sa novom tabelom bi pao na testovima.

**Predlog:** posebna skripta za migraciju lokalne test baze (i probu vraćanja na privremenoj `scout_mig_*` bazi), ili pravilo da zadaci sa migracijom čekaju vlasnika.

## Ovo je nebezbedno

### 3. Day 66b: oslobađanje OpenAI rezervacije i kod timeouta

Kriterijum glasi: „Failed/timed-out/retried OpenAI requests release the reservation or charge actual cost, never the maximum.“

Kod timeouta ili prekinute veze OpenAI je možda ipak obradio zahtev i naplatio ga. Zato Day 47.1 tada namerno zadržava rezervaciju, da potrošnja ne bi prešla limit. Kriterijum kako je napisan otvara put nekontrolisanoj potrošnji.

**Bezbedna verzija:** rezervacija se oslobađa samo kada je sigurno da ništa nije naplaćeno, na primer kada zahtev nije ni stigao do OpenAI ili kada ga je OpenAI odbio pre obrade. Kod neizvesnog ishoda rezervacija ostaje. **Predlog:** preformulisati kriterijum.

### 4. Neke dozvoljene git komande su preširoke

- `git branch:*` dozvoljava i `git branch -f master …` i `git branch -D …`, čime se može pomeriti ili obrisati `master`.
- `git switch:*` dozvoljava prelazak na `master`, a `git commit:*` commit tamo (pravilo 4 to zabranjuje samo rečima).
- `git add:*` dozvoljava `git add -A`, što bi ubacilo i nepoznate fajlove, na primer `install.cmd` u korenu repozitorijuma.

**Predlog:** suziti, na primer samo `git switch autopilot` i `git switch -c autopilot`, i `git add` samo sa navedenim putanjama.

### 5. `npx prettier:*` je dozvoljen

Prettier preformatira cele fajlove i pravi velike, nečitljive izmene. Projekat namerno radi samo ciljane izmene. **Predlog:** ukloniti ga sa liste.

### 6. Prekinut ciklus se pogrešno vodi kao tuđ rad

`STATE.md` se ažurira tek na kraju ciklusa (korak 10). Ako ciklus prekine limit korišćenja ili greška, sledeći ciklus vidi izmene koje ne može da pripiše sebi (korak 2) i staje sa `BLOCKED`, umesto da nastavi.

**Predlog:** `CURRENT` i „Notes for next cycle“ upisivati na početku zadatka, pre prve izmene koda.

## Manje bitno

### 7. Samo ceo test paket

Pojedinačni testovi (`npx tsx --test tests/x.test.ts`) nisu dozvoljeni, samo ceo `npm test`. Sa ponovljenim pokretanjima od strane reviewera to su verovatno tri do četiri puna pokretanja po ciklusu. Testovi traže i da lokalni Postgres radi; ako ne radi, `autopilot.ps1` pokušava ponovo do 8 sati (16 × 30 minuta).

### 8. Nema provere u pregledaču

Dev server nije dozvoljen, i to namerno, da ne bi bilo pravih API poziva. Zahtev reviewera „works at 375px“ (Day 68, 71, 75) zato ostaje „treba da proveri vlasnik“. To je već zabeleženo u `STATE.md`.

### 9. `npm audit` traži internet

Day 76 traži `npm audit`, koji nije na listi dozvoljenih i traži mrežu. Taj deo zadatka neće moći da se uradi.

## Redosled

Tačke 1 i 2 moraju se rešiti pre pokretanja autopilota, inače nijedan ciklus neće moći da napravi commit. Tačke 3 i 4 preporučujem pre prvog noćnog rada.

## Ispravke

Urađeno 24. 12. 2026, uz prisustvo vlasnika. Sve provere ispod su stvarno pokrenute na ovoj mašini.

Nova komanda `npx tsx scripts/autopilot/guard.ts` je jedini ulaz autopilota za rizične operacije. Odluke su u `scripts/autopilot/rules.ts`, a testovi u `tests/autopilotGuard.test.ts` (10 testova za odbijanja). Dozvoljene lokalne baze su upisane u kod: `scout_test` na ovoj mašini i privremene `scout_mig_autopilot_*` baze. Sve ostalo se odbija, a `SCOUT_DB_TARGET` različit od lokalnih vrednosti zaustavlja svaku komandu. Guard čita `.env.local` samo da pronađe adresu test baze (isto kao `npm test`) i nikad je ne ispisuje.

| # | Tačka | Status | Kako |
|---|---|---|---|
| 1 | Build ne prolazi | **rešeno** | `guard.ts build` pokreće `next build` sa `scout_test` i lažnim `NEON_AUTH_BASE_URL`, bez izmene `.env`. Provereno: build prošao, u ispisu nema adresa ni ključeva. |
| 2 | Migracije na `scout_test` | **rešeno** | `guard.ts migrate-test` (samo `scout_test`, `SCOUT_DB_TARGET=local-test`) i `guard.ts rollback-check` (najnovija migracija gore, dole, gore na privremenoj bazi, poređenje šeme, brisanje baze). Provereno: 54 od 54 primenjeno; rollback 54 → 53 → 54, šema ista, privremena baza obrisana. |
| 3 | OpenAI rezervacija kod timeouta | **rešeno u roadmapu** | Vlasnik je preformulisao Day 66b: oslobađanje samo kada je sigurno da ništa nije naplaćeno. Kod još nije menjan; to je zadatak Day 66b. |
| 4 | Preširoke git komande | **rešeno** | `git add` i `git commit` više nisu dozvoljeni; ide se kroz `guard.ts commit`. Dozvoljeni su samo `git switch autopilot`, `git switch -c autopilot` i `git branch --show-current`; `git branch -f/-D/-M` i `commit --amend` su zabranjeni. Guard odbija granu različitu od `autopilot` (provereno na `master`: odbijeno, ništa nije stavljeno u stage), zatim `.`, globove, foldere, putanje van repozitorijuma, `.env*`, `install.cmd`, ključeve, backupe, `node_modules`, i već stage-ovane tuđe izmene. Pre commita traži tajne u izmenama; ako ih nađe, vraća fajlove iz stage-a i ne commituje. |
| 5 | `npx prettier` | **rešeno** | Uklonjen sa liste dozvoljenih i dodat u zabranjene. |
| 6 | Prekinut ciklus | **rešeno** | `AUTOPILOT.md` korak 4: `CURRENT` i „In progress“ se upisuju u `STATE.md` pre prve izmene koda. |
| 7 | Samo ceo test paket | **rešeno** | `guard.ts test-file tests/<ime>.test.ts` pokreće jedan fajl kao `npm test`. Provereno: 10/10; `tests/*.test.ts` odbijen. |
| 8 | Nema provere u pregledaču | **prihvaćeno** | Ostaje namerno; UI provere na 375px idu vlasniku. |
| 9 | `npm audit` | **rešeno u roadmapu** | Day 76 sada samo pravi spisak zavisnosti; `npm audit` pokreće vlasnik. |

### Dodatno

- **Autopilot ne može da menja sopstvena pravila.** `guard.ts commit` odbija `.claude/`, `scripts/autopilot/`, `scripts/autopilot.ps1` i `docs/AUTOPILOT.md`. Ove fajlove menja samo vlasnik.
- **Vremenska bomba u testovima iz Day 62.5.1.** Pun `npm test` je pao na jednom testu (918/919). Uzrok nije guard: `tests/day6251.test.ts` koristi fiksni datum (10. 12. 2026), a `removeXContent` je dobijao pravi datum, pa je posle 35+ dana snimak ispao van prozora. Ispravljeno samo u testu: svim pozivima se prosleđuje datum testa. Posle toga: 919/919.
- **Preflight na `master`** javlja da grana nije `autopilot` i kako je napraviti, a ostale provere prolaze: lokalni Postgres i `scout_test` dostupni, 54 od 54 migracija, nema produkcionog cilja.
- **Nije provereno uživo:** odbijanje commita zbog tajne i uspešan commit, jer oba traže granu `autopilot`. Oba su pokrivena testovima u `tests/autopilotGuard.test.ts`.
- **`install.cmd`** je već bio obrisan pre ovih izmena.

### Provere

| Provera | Rezultat |
|---|---|
| `guard.ts preflight` | radi (na `master` javlja granu, ostalo ok) |
| `guard.ts build` | build prošao |
| `guard.ts test-file` | 10/10; glob odbijen |
| `guard.ts migrate-test` | 54 od 54 migracija |
| `guard.ts rollback-check` | 54 → 53 → 54, šema ista, baza obrisana |
| `guard.ts commit` na `master` | odbijeno, ništa u stage-u |
| `npm test` | 919/919 |
| `npx tsc --noEmit`, `npx eslint .` | bez grešaka |

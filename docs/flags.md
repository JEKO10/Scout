# Scout: svi prekidači

Napisano na Day 81, iz koda na grani `autopilot`. Ovde nije provereno šta je trenutno podešeno u Vercelu.

Kako rade:

- Prekidač je uključen samo ako je vrednost tačno `true`. Prazno, `false`, `TRUE` i `1` znače isključeno.
- Svi su podrazumevano isključeni.
- Promena u Vercelu važi tek od novog deploya.
- „Klik košta“ znači plaćen poziv ka OpenAI-ju ili X-u. Procene cena su iz `docs/cost-model.md`, za `gpt-5.5`.
- Preporuka važi za prva 2–3 testera. Odluka je tvoja.

`tests/day81.test.ts` pada ako se u kodu neka promenljiva poredi sa `"true"`, a nema je u ovom dokumentu ili u `scripts/ops/check-deploy-config.ts`.

## 1. Preporuka: uključiti

Prvo ih pogledaj lokalno u pregledaču, i na 375px. Nijedan ne pravi trošak.

| Prekidač | Šta radi | Klik košta? | Prvi testeri |
|---|---|---|---|
| `FIRST_RUN_GUIDE_ENABLED` | Lista prvih koraka i označen primer misije, na Home i na kraju onboardinga (Day 68) | Ne | Uključeno |
| `CONTENT_QUALITY_GATE_ENABLED` | Provera nacrta pravilima: dužina, AI fraze, ponavljanje, tvrdnje. Tekst predug za X ne može da se odobri na Home (Day 69) | Ne | Uključeno |
| `INBOX_SPEED_ENABLED` | Prečice na tastaturi, odluka o više nacrta odjednom i poništavanje na Home (Day 71) | Ne | Uključeno |
| `WEEKLY_REVIEW_ENABLED` | Stranica `/review` sa nedeljnim pregledom. Ne šalje email (Day 73) | Ne | Uključeno |
| `SHARED_HANDLE_CACHE_ENABLED` | Odgovor X-a o nalogu čuva se 24 sata i deli među korisnicima (Day 72). Nema šta da se gleda u pregledaču | Ne, štedi $0.01 po ponovljenoj proveri | Uključeno, posle migracije 55 |
| `SCOUT_TEST_MODE` | Zajednička kočnica: jedno automatsko skeniranje istovremeno (ručna se ne ograničavaju) i najviše 100 zahteva ka X-u dnevno za ceo Scout. Svima skraćuje skeniranje: najviše 120 sekundi, do 10 objava po nalogu posle prvog puta, bez odgovora i bez citata čiji original nedostaje. Nalozima bez plana Starter ili Pro ograničava i broj naloga i skeniranja | Ne | Uključeno |

## 2. Tvoja odluka, preporuka: isključeno

| Prekidač | Šta radi | Klik košta? | Prvi testeri |
|---|---|---|---|
| `STYLE_LEARNING_ENABLED` | Uči stil iz odobravanja, izmena i odbijanja, i koristi ga u odgovorima (Day 70) | Ne, ali menja prompt za odgovore | Isključeno do provere sa pravim modelom (G3) |
| `LIGHT_MODEL_ENABLED` | Manji model za predloge ključnih reči i profil kupca (Day 72) | Smanjuje cenu tih poziva | Isključeno dok se ne provere cena i kvalitet |
| `HOOK_GENERATOR_ENABLED` | „Suggest openings“ u Studiju (Day 78) | **Da**, oko $0.02 | Isključeno do G3 |
| `CONTENT_REPURPOSING_ENABLED` | „Rework it“ u Studiju: korisnikov tekst postaje objava, thread ili opis (P2) | **Da**, do oko $0.04 | Isključeno do G3 i rečenice u Privacy Policy |
| `VIDEO_SCRIPT_ENABLED` | „Write the script“ u Studiju: scenario za kratak video (P3) | **Da**, do oko $0.05 | Isključeno do G3 i rečenice u Privacy Policy |
| `FOUNDING_SECTION_ENABLED` | Founding ponuda na početnoj, samo tekst (Day 75). Čita se pri buildu | Ne | Isključeno dok nema cene |
| `INSTAGRAM_WAITLIST_ENABLED` | Pitanje o Instagramu na početnoj, broji klikove (Day 77). Čita se pri buildu | Ne | Isključeno; bezopasno je i ako ga uključiš |
| `CSP_ENFORCED` | Content-Security-Policy blokira, umesto da samo prijavljuje (Day 76). Čita se pri buildu | Ne | Isključeno do provere sa otvorenom konzolom (`docs/security.md`) |
| `X_COMPLIANCE_JOBS_ENABLED` | Jednom dnevno pita X koje su sačuvane objave obrisane | Bez klika; cena kod X-a nije potvrđena | Isključeno dok se ne potvrde pristup i cena |
| `X_ANALYTICS_AUTO_ENABLED` | Automatsko osvežavanje statistike za povezane naloge na plaćenim planovima. Radi samo ako je `X_ANALYTICS_AUTO_MAX_PER_DAY` veće od nule | Bez klika; do $0.11 po osvežavanju, iz limita korisnika | Isključeno |

## 3. Mora ostati isključeno

Provera pre objavljivanja prijavljuje grešku ako je bilo koji od ovih uključen.

| Prekidač | Šta radi | Klik košta? | Zašto je isključeno |
|---|---|---|---|
| `LEAD_SCOUT_ENABLED` | Traženje mogućih kupaca i CRM | **Da**, i svako skeniranje (oko $0.017 po proverenoj objavi) | Pravila X-a o profilisanju nisu razjašnjena (G1, pitanje 7) |
| `COMPETITOR_INTELLIGENCE_ENABLED` | Poređenje sa drugim nalozima | Dodavanje naloga proverava ga na X-u ($0.01) | Pravni razlozi |
| `PEER_REFRESH_ENABLED` | Ponovno čitanje objava tih naloga sa X-a. Traži i prethodni prekidač | **Da**, čitanja sa X-a | Isto |
| `TREND_HISTORY_ENABLED` | Dnevni zbirni podaci i istorija trendova od 30 dana | Ne | Pravni razlozi |
| `CONTENT_QUALITY_AI_CHECK_ENABLED` | „Check with AI“ na nacrtu. Traži i `CONTENT_QUALITY_GATE_ENABLED` | **Da**, oko $0.02 | Do G3 |
| `INBOX_AUTO_PREPARE_ENABLED` | Scout sam priprema odgovore i objave, ako korisnik to uključi | Bez klika, plaćeni pozivi | Troši bez klika; nije odobreno |
| `X_PUBLISHING_ENABLED` | Objavljivanje na X iz Scouta | Objavljivanje X posebno naplaćuje | Nije deo bete; zaključavanje nacrta nije isprobano na Neonu (Day 79) |
| `PADDLE_LIVE_ENABLED` | Naplata pravim novcem | Kupac plaća | G5 |
| `FOUNDING_PLAN_ENABLED` | Prodaja founding plana | Kupac plaća | Nema cene (Day 67) |
| `NEXT_PUBLIC_REGISTRATION_OPEN` | Registracija bez pozivnice. Čita se pri buildu | Ne | G7; tada po `docs/launch-checklist.md` |

## 4. Kočnice za hitne slučajeve i povezivanje sa X-om

| Prekidač | Šta radi | Klik košta? | Prvi testeri |
|---|---|---|---|
| `AUTOMATIONS_KILL_SWITCH` | `true` zaustavlja sve automatizacije | Ne | Isključeno |
| `X_PUBLISHING_PAUSED` | `true` zaustavlja zakazane objave; važno samo uz `X_PUBLISHING_ENABLED` | Ne | Isključeno |
| `X_OAUTH_ENABLED` | Tester povezuje svoj X nalog prijavom na X. Traži `X_CLIENT_ID`, `X_CLIENT_SECRET` i `TOKEN_ENCRYPTION_KEY` | Povezivanje može da pročita korisnikove objave, iz njegovog limita | Ostavi kako je sada u produkciji i proveri da radi |

O `X_OAUTH_ENABLED`: dok je isključen, tester samo upiše svoj X nalog, a Scout ne zna da li je zaista njegov.

## 5. Podešavanja koja nisu prekidači, a menjaju cenu

- `OPENAI_DAILY_USD_LIMIT`: obavezno, preporuka do 5. Bez njega Scout odbija svaki poziv ka OpenAI-ju.
- `SCOUT_X_DAILY_POST_READ_LIMIT`: obavezno. Jedno čitanje je $0.005, pa je 1.000 čitanja najviše $5 dnevno.
- `OPENAI_SCORING_REASONING_EFFORT`: prazno ili `low`. `default` poskupljuje ocenjivanje za oko 70%.
- `SCOUT_SCORING_STRATEGY`: prazno ili `baseline`. Ostale su jeftinije, ali nalaze manje dobrih objava.
- `OPENAI_LIGHT_MODEL`: koristi se samo uz `LIGHT_MODEL_ENABLED`.

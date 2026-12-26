# Pregled u pregledaču, korak po korak

Napisano na Day 83. Pokriva AP9, BP3, CP2 (delimično) i CP4 iz `docs/owner-decisions.md`, i ono što treba videti pre odluka A1–A3.

- **Ne košta ništa.** Server iz koraka 2 nema ključeve za OpenAI, X, Slack i Paddle, ma šta pisalo u `.env`. G3 za ovo ne treba.
- **Podaci su izmišljeni.** Dva demo naloga, i treći samo za interni pregled, žive samo u lokalnoj bazi `scout_qa`.
- **Vreme:** oko 80 minuta, po mojoj proceni, bez pripreme. Pripremu (korak 1) radiš jednom.
- Autopilot ne sme da pokrene dev server, pa ovaj put niko još nije prošao. Komande su testirane koliko može bez njega (vidi `docs/reports/day-83.md`).

Beleži ovako: stranica, širina, šta ne valja, snimak ekrana. Na kraju prepiši u STATE.md, pod „Owner notes“.

## 1. Priprema (jednom)

Treba ti **razvojna grana u Neonu sa uključenim Neon Auth** (AP8), bez pravih podataka. Bez nje lokalna prijava ne radi.

1. U Neon konzoli, na toj grani, među dozvoljene adrese dodaj `http://localhost:3000` i napravi jednog korisnika sa lozinkom. Ne koristi nalog koji već ima svoj Scout profil u `scout_qa`.
2. U korenu projekta napravi fajl `.env.qa.local` sa dva reda: `NEON_AUTH_BASE_URL=` (adresa **razvojne** grane) i `NEON_AUTH_COOKIE_SECRET=` (bilo koji nasumičan tekst od bar 32 znaka). Git ga ignoriše. Vrednosti ne šalji nikome.
3. U istoj grani, u SQL editoru, pokreni `select id, email from neon_auth."user";` i kopiraj `id` tog korisnika.
4. Dovedi bazu do poslednje migracije i ubaci demo podatke:

   ```
   npx tsx scripts/qa/seed-demo.ts --migrate
   ```

Skripta sama nalazi `scout_qa` na istom Postgresu na kom je `scout_test` i odbija svaku drugu bazu. Ako migracije ne uspeju jer baza ne postoji (`REFUSED: the migrations failed`), napravi praznu bazu `scout_qa` na tom Postgresu i ponovi.

**Komande tokom pregleda** (u drugom terminalu; server ne mora da se gasi):

| Šta | Komanda |
|---|---|
| Aktivan nalog: 14 dana rada | `npx tsx scripts/qa/seed-demo.ts --user-id <id>` |
| Nov nalog, pre prvog skeniranja | `npx tsx scripts/qa/seed-demo.ts --user-id <id> --as new` |
| Istekla pozivnica | `npx tsx scripts/qa/seed-demo.ts --user-id <id> --as expired` |
| Interni nalog, za deo E | `npx tsx scripts/qa/seed-demo.ts --user-id <id> --as internal` |
| Nikad pozvan (briše demo naloge) | `npx tsx scripts/qa/seed-demo.ts --reset` |

Svako pokretanje vraća demo podatke na početak, pa slobodno klikći. Vremena se računaju od trenutka pokretanja: **pokreni ga istog dana kad gledaš**, jer Home pokazuje samo razgovore iz poslednjih 48 sati.

## 2. Pokretanje

```
npx tsx scripts/qa/dev.ts
```

Otvara se na `http://localhost:3000`. Uključeni su prekidači za prve testere (A2, `docs/flags.md`, odeljak 1), samo u tom procesu; ništa se ne upisuje. Pri pokretanju ispiše koji su uključeni. Ako je port 3000 zauzet, Next uzme drugi: tada ugasi stari server i pokreni ponovo.

Redosled prekidača (ugasi server sa Ctrl+C, pa pokreni sledeći):

| Red | Komanda | Za koji deo |
|---|---|---|
| 1 | `npx tsx scripts/qa/dev.ts` | Delovi A–E |
| 2 | `npx tsx scripts/qa/dev.ts --flags panels` | Deo F: tri panela u Studiju |
| 3 | `npx tsx scripts/qa/dev.ts --flags csp` | Deo G: poruke u konzoli |
| 4 | `npx tsx scripts/qa/dev.ts --flags public` | Deo H: otvorena registracija |

`--flags none` pokazuje Scout bez ijednog novog prekidača, ako želiš da uporediš.

**Dve širine:** prvo običan prozor, zatim DevTools (F12) → ikona telefona → širina 375. Na 375px svuda tražiš isto: ništa ne beži udesno, dugmad se mogu pogoditi prstom, tekst se ne preklapa.

**Šta će sa namerom da ne uspe:** „Run Scout“, dodavanje naloga, pisanje novih odgovora i sva AI dugmad javljaju grešku, jer su pozivi isključeni. Gledaj samo da li je poruka razumljiva. Kupovina na `/pricing` je zatvorena. Linkovi ka X-u vode na objave koje ne postoje. Ako se otvori X-ov prozor za pisanje, **zatvori ga bez objavljivanja**: tamo si prijavljen svojim pravim nalogom.

## 3. Pregled

### A. Bez pozivnice (10 min)

Komanda: `--reset`. Zatim se prijavi na `/auth/sign-in`.

| Adresa | Šta gledaš | Odluka |
|---|---|---|
| `/` | Naslov: staje li u dva-tri reda na telefonu i da li obećava ono što Scout radi. Lead Scout se ne pominje | A1, A4 |
| `/opengraph-image` | Slika za deljenje: tekst nije odsečen | A1 |
| `/pricing` | Prijavljen, a nepozvan: dugmad ne nude ono što ne može da dobije | AP9 |
| `/no-access` | „Scout is invitation-only right now“ i odjava. Ako piše „Verify your email first“, email tog korisnika nije potvrđen: i to je ispravno | AP9 |

### B. Istekla pozivnica (5 min)

Komanda: `--as expired`.

| Adresa | Šta gledaš | Odluka |
|---|---|---|
| `/dashboard` | Vraća te na `/no-access`: „Your access to Scout has ended“. **Ne potvrđuj brisanje naloga** | AP9 |
| `/pricing` | Isto kao gore, za nekog ko je imao pristup | AP9, C8 |

### C. Nov nalog (10 min)

Komanda: `--as new`.

| Adresa | Šta gledaš | Odluka |
|---|---|---|
| `/dashboard` | Lista prvih koraka: Brain i nalozi završeni, sledeće je skeniranje. Primer misije je jasno označen kao primer | A2 |
| `/onboarding?step=scan` | Poslednji ekran onboardinga, sa istim primerom | A2 |
| `/opportunities`, `/review` | Prazna stanja: jasno je šta je sledeće | A2, AP9 |

### D. Aktivan nalog (35 min)

Komanda: `--user-id <id>` bez `--as`. Ovo je najvažniji deo.

| Adresa | Šta gledaš | Odluka |
|---|---|---|
| `/dashboard` | Dva napisana odgovora, razgovor i objava. Vidi li se za 10 sekundi šta da uradiš prvo? | A2, AP9 |
| `/dashboard` | Objava „Before you change a price…“ je preduga: odobravanje je blokirano dok je ne skratiš. Odgovor „The profile step…“ ima napomenu o AI frazi | A2, B5 |
| `/dashboard` | „Keyboard shortcuts“, pa J, K, E, X. Izaberi oba odgovora, odobri ih zajedno, pa ih poništi. Nakon toga pregledaj i tasterom A | A2, BP2 |
| `/dashboard` | U odgovor nalepi reč od 80 slova bez razmaka: kartica se ne širi, i na 375px | AP9 |
| `/opportunities` | Otvara se na „New“; prođi i ostale filtere. Odbačeni razgovori se namerno ne vide ni u jednom. Da li razlog uz svaki zvuči kao razlog? | AP9 |
| Jedan razgovor odatle | Odgovor, izmena, napomene uz tekst | A2 |
| `/studio` | Nacrti u više stanja. „Draft with quality notes“ pokazuje napomene, „Onboarding in four steps“ je thread | A2 |
| `/studio` | Otvori „Setup screens“, u DevTools izaberi Network → Offline, izmeni tekst, vrati mrežu i osveži stranicu: ponuda „Restore them“ vraća izmenu | B6 |
| `/calendar` | Jedan plan sutra, jedan za tri dana, jedan propušten | AP9 |
| `/trends` | Tri trenda: „SaaS pricing“ (Rising), „Customer onboarding“ (Established) i „First customers“ (Cooling). Otvori prvi | AP9 |
| `/review` | Prošla i tekuća nedelja, i link sa Home | A2 |
| `/watchlist` | Sedam aktivnih naloga, jedan pauziran, istorija skeniranja sa jednim neuspelim | AP9 |
| `/account/settings` | Plan i potrošnja: Starter preko pozivnice, sa datumom isteka | AP9 |
| `/automations`, `/strategy`, `/autopilot` i ceo meni | Prazna stanja. Lead Scout i CRM se ne pominju ni na ovim stranicama ni u meniju (`/terms` i `/privacy` još pominju Lead Scout, to je A12) | A4, A12 |

### E. Interni pregled (3 min)

Komanda: `--as internal`.

| Adresa | Šta gledaš | Odluka |
|---|---|---|
| `/dev/runs` | „Private beta“: dva testera, jedan je stigao do odgovora, jedan nije skenirao. Ovde ćeš pratiti prave testere. Taj deo vidi samo interni nalog | BP3 |

### F. Paneli u Studiju (5 min)

Komanda: `--user-id <id>` bez `--as`. Server: `--flags panels`. Gledaš samo izgled. Klik javlja grešku, a kvalitet teksta se vidi tek uz G3.

| Adresa | Šta gledaš | Odluka |
|---|---|---|
| `/studio` | „Suggest openings“, „Rework it“, „Write the script“: je li jasno šta svaki radi i da nije previše na jednoj stranici | A3, A14 |
| Trend → Studio | Link sa stranice trenda prenosi temu | A3 |

### G. Konzola pregledača (5 min)

Server: `--flags csp`. Otvori DevTools → Console i prođi: odjava, prijava, Home, Studio, `/account/settings`.

Tražiš crvene poruke „Content Security Policy“. Ako ih nema, to je dobar znak za CP2, ali ne i dovoljan: kupovina u Paddle Sandboxu ovde ne može da se proba, a dev server ima nešto blažu zaštitu od produkcije.

### H. Otvorena registracija (7 min) — na kraju

Prvo pokreni `--reset` i **odjavi se**. Zatim server: `--flags public`. Ne pravi nalog i ne prijavljuj se: prijavljen korisnik bi dobio svoj pravi nalog u `scout_qa`, pa ga demo više ne bi mogao da koristi.

| Adresa | Šta gledaš | Odluka |
|---|---|---|
| `/` | Dugme „Start for free“, tekst bez „private beta“, founding ponuda i pitanje o Instagramu | CP4, C7, B7 |
| `/pricing` | Dugme je „Start free“. Rečenica „If you were invited to the private beta…“ ovde ostaje namerno | CP4 |
| `/auth/sign-up`, `/opengraph-image` | Forma za registraciju se vidi; slika ne pominje „private beta“ | CP4 |

## 4. Posle pregleda

1. `npx tsx scripts/qa/seed-demo.ts --reset` briše demo naloge. Ostalo u bazi ostaje kako je bilo.
2. U STATE.md, pod „Owner notes“, upiši: šta ne valja, i odgovore na A1, A2 i A3.
3. Šta ovim **nije** provereno: pravi OpenAI i X (G3), Paddle (CP1), produkcija (BP2), i pravi onboarding od prvog koraka do Braina, jer on pravi plaćene pozive.

## Ako nešto zapne

| Poruka | Šta znači |
|---|---|
| `REFUSED: DATABASE_URL in this shell isn't…` | U terminalu je podešena druga baza. Otvori nov terminal |
| `REFUSED: SCOUT_DB_TARGET…` | Isto: otvori nov terminal |
| `REFUSED: this sign-in already has its own…` | Taj korisnik već ima svoj nalog ili pozivnicu u `scout_qa`. Napravi drugog korisnika na razvojnoj grani |
| `REFUSED: NEON_AUTH_BASE_URL… production's` | U `.env.qa.local` je produkciona adresa. Stavi adresu razvojne grane |
| `ERROR: scout_qa is missing migrations` | Pokreni sa `--migrate` |
| `REFUSED: the migrations failed` | Razlog je u redovima iznad. Najčešće baza `scout_qa` ne postoji ili Postgres ne radi |
| Prijava odmah puca | `http://localhost:3000` nije među dozvoljenim adresama, ili je Scout na drugom portu |

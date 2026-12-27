# Scout: odluke koje čekaju vlasnika

Napisano na Day 82 (26. 12. 2026), iz `docs/autopilot/STATE.md` i svih izveštaja od Day 66 do P4. Stanje u Vercelu, Neonu, X i OpenAI konzoli odavde se ne vidi.

**Kako da završiš za 20 minuta:** pročitaj odluke (oznake A, B, C, D) i u STATE.md, pod „Owner notes“, upiši jedan red:

> Day 82: prihvatam sve preporuke, osim B3 (…) i C6 (…). A8: … A9: …

- Tako odobravaš samo odluke i male izmene koda koje su ovde navedene. **Ne** odobravaš deploy, trošak, pozivanje testera, nove servise, naplatu ni javno lansiranje: za to služe gate-ovi G1–G7 u `docs/roadmap.md`, koje štikliraš samo ti. Redovi sa oznakom **[gate]** važe tek tada.
- U 20 minuta ne staju provere (oznake AP, BP, CP) i podaci A8–A11: upiši ih kad ih budeš imao u rukama.
- Lozinke, ključeve i adrese baza ne upisuj nigde u repozitorijum. Lične podatke za pravne stranice upiši samo ako pristaješ da ostanu u git istoriji.

**Stanje 27. 12. 2026:** prihvaćene su A1–A7, A12–A14, B3, B5–B7, C3–C5, C7, C8 i D1–D13, a provere AP2 (za trenutni kod) i AP4 su urađene. Ažuriranje ranjivih paketa iz AP4 još čeka vlasnika. U kodu su od Day 87b: A1, A5 i B3. Nacrt teksta za C4 je u `docs/legal/open-registration-draft.md`. Prihvaćene su i **A15–A18** i **B8**: A16–A18 su u kodu od Day 90, B8 od Day 91 (80 sekundi po pokušaju, 140 za Brain; broj potvrdi posle probe iz B1), a A15 čeka Day 66c. Novo pitanje je **A19**.

## 1. Pre deploya

### Prvo ovo, danas

| # | Provera | Preporuka i razlog | Ako ne uradiš ništa |
|---|---|---|---|
| AP1 | Pravi li Vercel Preview deploye grane `autopilot`, i imaju li oni produkcioni `DATABASE_URL`? | Ukloni ga iz Preview okruženja: Scout ne razlikuje Preview od produkcije | Ako ga imaju, neobjavljen kod već može da menja prave podatke |
| AP2 | Ima li tajni u git istoriji? `npx tsx scripts/scan-secrets.ts` | Pokreni odmah: istorija je već na GitHub-u. Ako nađe pravi ključ, prvo ga zameni | Skener nije nijednom pokrenut, pa se ne zna |
| AP3 | Koristiš li lozinku lokalnog Postgresa još negde? | Ako da, promeni je: na Day 66 se ispisala u sesiji | Ostaje ista |

### Odluke

| # | Pitanje | Preporuka i razlog | Ako ne odgovoriš |
|---|---|---|---|
| A1 | Naslov „Every morning … replies already written“: ostaje? | Zameni: „The X conversations worth joining, with replies in your voice one tap away.“ U beti odgovor nastaje na dodir, a skeniranje nema zadat sat | Sadašnji naslov izlazi čim se kod objavi |
| A2 | Prihvataš li preporuke za prekidače iz `docs/flags.md`? | Da. Uključeno: prvi koraci, provera nacrta, brži Home, nedeljni pregled, keš naloga, `SCOUT_TEST_MODE`. Nijedan ne pravi trošak | Novi prekidači ostaju isključeni, a testeri dobijaju Scout bez tih pomoći |
| A3 | Učenje stila, predlozi prvih rečenica, prerada teksta i video scenario: isključeni za prve testere? | Da. Kvalitet sa pravim modelom nije proveren. Posle probe (B1) pitam te ponovo; ništa se ne uključuje samo. Video neka ostane isključen celu prvu betu: sporedan je | Ostaju isključeni |
| A4 | Lead Scout isključen dok X ne potvrdi da je ocenjivanje kupaca dozvoljeno? | Da. Pravila X-a zabranjuju „individual profiling“ | Ostaje isključen |
| A5 | Ispraviti procene troška i smanjiti najduži odgovor pri ocenjivanju sa 8.000 na 5.000 tokena? (`docs/cost-model.md`, odeljak 6, tačke 3–5) | Da. Skeniranja pri kraju limita duže ostaju puna. Rizik: odgovor preko 5.000 bi se prekinuo, platio i ocenjivao ponovo; najduži izmeren je oko 3.000 | Ništa se ne menja. Mesečni limit važi u oba slučaja |
| A6 | Napraviti beleženje cene po zadatku (P4, korak B) pre bete? | Ne. Traži još jednu migraciju pred deploy, a ne zna se da li će testeri praviti planove. Izveštaj nije dao predlog; pitam ponovo uz D4 | Ne pravi se |
| A7 | Provera obrisanih objava kod X-a (Batch Compliance): uključiti? | Da, čim X potvrdi pristup i cenu (AP10). Na Day 64 je zabeleženo da ovo zadržava objavu i da samo ručno uklanjanje nije odobreno | Deploy i beta čekaju, osim ako izričito prihvatiš rizik: objave obrisane na X-u ostaju kod nas do zahteva za uklanjanje ili isteka roka |

### Podaci za pravne stranice (deo G1; otključava Day 66c)

Bez ovih podataka stranice ostaju nacrti sa prazninama, a deploy čeka.

| # | Šta treba | Preporuka i razlog |
|---|---|---|
| A8 | Puno ime ili firma, registrovana adresa, i emailovi za podršku, privatnost i bezbednost | Za sva tri može jedna adresa: manje da se prati. Javna adresa ide i na stranicu Contact, koja je sada bez ijednog kanala |
| A9 | Rok za povraćaj novca i koliko se čuvaju rezervne kopije | Moj predlog: 14 i 30 dana. Prvi mora da se slaže sa uslovima kod Paddle-a, potvrdi i sa pravnikom. Drugi važi samo ako stare kopije zaista brišeš: `backup.ts prune` se pokreće ručno |
| A10 | Merodavno pravo i sud, granica odgovornosti, pravni osnov obrade | Pitaj pravnika: ovo ne treba da napiše AI |
| A11 | Šta na tvom OpenAI nalogu piše o čuvanju i treniranju na podacima? | Prepiši tačno šta piše: ta rečenica ide u Privacy Policy |

### Izmene pravnog teksta (uz Day 66c)

| # | Pitanje | Preporuka i razlog | Ako ne odgovoriš |
|---|---|---|---|
| A12 | Napisati u Uslovima i Privacy Policy da je Lead Scout u beti isključen? | Da: sada opisuju funkciju koju testeri nemaju | Tekst ostaje netačan |
| A13 | Odgovara li ti rečenica o učenju iz odluka, dopunjena na Day 70 (Privacy Policy)? | Da, ali je pročitaj: opisuje i funkciju koja je još isključena | Izlazi ovakva čim se kod objavi |
| A14 | Dodati da se tekst unet u preradu i video scenario šalje OpenAI-ju? | Da: na samom panelu za preradu to već piše, a na stranici ne | Ta dva prekidača ostaju isključena |
| A15 | Dodati u Privacy Policy da nedeljni plan (`/strategy`) šalje OpenAI-ju i brojke naloga? (Day 89) Šalje broj pratilaca, preglede i procenat reakcija, naloge koje pratiš u Scoutu i, ako je X povezan, klikove na profil i linkove, koje X pokazuje samo vlasniku naloga. Deo „AI processing“ to ne pominje | Da, uz Day 66c: strana je uključena za testere, a tekst je nepotpun | Politika ostaje nepotpuna |

### Brisanje podataka u kodu

| # | Pitanje | Preporuka i razlog | Ako ne odgovoriš |
|---|---|---|---|
| A16 | Brisati i zajedničku kopiju tuđe objave (`x_posts`) kad istekne 30 dana? (Day 89) Čišćenje preskače kopiju dok na nju pokazuje neka prilika (one se ne brišu dok postoji nalog) i dok neka objava nije ocenjena ni odbijena, makar joj rok istekao. Taj tekst ostaje u bazi bez roka, iako se u Scoutu više ne vidi. Politika pominje izuzetak za prilike, ali rečenica iznad spiska kaže da posle roka ostaju samo ID i link | Da, pre deploya: mala izmena upita (`deleteExpiredCachedPosts` u `db/queries/cleanup.ts`), za oba izuzetka, i test, bez migracije | Politika protivreči sama sebi, a tekst objava obrisanih na X-u može da ostane kod nas |
| A17 | Kad neko traži da uklonimo njegovu objavu, ukloniti je i tamo gde ju je citirao neko drugi? (Day 89) Sada `removeXContent` traži samo ID i autora same objave. Tekst citirane objave stoji uz objavu koja je citira i ostaje. Isto tako, uklanjanje po autoru ne nalazi objave uvezene iz CSV fajla: one nestaju tek 30 dana od objavljivanja | Da, pre prvih testera. Autopilot prvo proverava može li se citirana objava pouzdano pronaći u onome što već čuvamo | Na zahtev brišeš samo objavu, ne i citate; odgovor 22 u `docs/content/faq.md` to kaže |
| A18 | Brisanje naloga da obriše i zahtev za pristup beti sa istim emailom? (Day 89) Sada zahtev (email, X nalog, poruka) ostaje do 12 meseci od slanja | Da, pre prvih testera: ko briše nalog, očekuje da ode sve. Mala izmena, verovatno bez migracije | Ostaje do 12 meseci, kako u politici i piše |
| A19 | Brisati i kratak citat iz objave u istoriji kupca u CRM-u? (Day 90) Kad neko ko je već u CRM-u ponovo objavi da nešto traži, Scout u istoriju upiše link i nekoliko reči iz te objave (`lead_activities`). Te reči ne briše ni rok od 90 dana ni uklanjanje objave na zahtev. Isto važi za predlog sledećeg koraka, koji AI piše na osnovu objave (`leads.suggestedAction`) | Da, pre uključivanja `LEAD_SCOUT_ENABLED`: reči i predlog obrisati, a link i datum ostaviti. Mala izmena, bez migracije. Dok je Lead Scout isključen, novi takvi zapisi ne nastaju | Stari zapisi, ako ih ima, ostaju dok postoji nalog ili taj kupac u CRM-u |

### Provere

| # | Provera | Preporuka i razlog | Ako ne uradiš ništa |
|---|---|---|---|
| AP4 | Poznati propusti u paketima: `npm audit --omit=dev` | Pokreni i pošalji rezultat; autopilot nema pristup mreži | Ne zna se |
| AP5 | Zakrpa za preusmeravanje u `app/auth/[path]/page.tsx` (Day 76, pitanje 2) | Primeni ručno na grani `autopilot`, kad autopilot stane (`docs/merge-plan.md`, odeljak 4) | Link sa tab znakom možda može da odvede prijavljenog korisnika na tuđi sajt |
| AP6 | Konzole Vercel, Neon, OpenAI i X, po spisku iz `docs/release-runbook.md`, odeljak 3 | Samo pogledaj i zapiši. Najvažnije: deploya li push sam, i da li je primenjeno tačno 46 migracija | Deploy čeka (G1) |
| AP7 | `OPENAI_SCORING_REASONING_EFFORT` u Vercelu | Prazno ili `low`: `default` je oko 70% skuplji po oceni | Ako je `default`, plaćaš više |
| AP8 | Neon Auth razvojna grana bez podataka (Day 66, pitanje 11) | Napravi je i javi samo putanju do fajla. Prava prijava još nije isprobana | Day 66d i deploy čekaju |
| AP9 | Pregled lokalno, i na 375px, po `docs/qa-session.md` | Prođi sve odjednom, posle AP8 (bez nje lokalna prijava ne radi). Oko 80 minuta, sa demo podacima i bez ijednog plaćenog poziva: B1 za ovo više ne treba (Day 83) | Greške u izgledu prvi vide testeri |
| AP10 | X konzola: ima li projekat Batch Compliance i po kojoj ceni? (Day 66, pitanje 6) | Pogledaj ili pitaj podršku X-a; od toga zavisi A7 | A7 ostaje otvoreno, a deploy čeka |

**Na kraju: G1**, pa **G2** (deploy, uz tebe). Dok ih ne štikliraš, ništa se ne objavljuje.

## 2. Pre prvih testera

### Odluke

| # | Pitanje | Preporuka i razlog | Ako ne odgovoriš |
|---|---|---|---|
| B1 | **[gate G3]** Koliko novca za probu sa pravim modelom? | Moj predlog: $10, upisano uz G3. Po proceni, poziv iz A3 je do oko $0.05, ocenjivanje 10 objava oko $0.06, a Brain oko $0.17, pa staje kratka provera svega iz A3. Pregled u pregledaču (AP9) ne čeka na ovo | Nema pravih poziva, A3 ostaje isključeno, a pravi onboarding ostaje neisproban |
| B2 | **[gate G4]** Ko su prva 2–3 testera? | Ljudi koji već redovno odgovaraju na X-u: oni najbrže vide da li Scout vredi. Najviše $4 mesečno po testeru | Beta ne počinje |
| B3 | Ako OpenAI padne, tester može da potroši svojih $4 bez stvarnog troška. Koju zaštitu dodati? (Day 66b2) | Predloge 1 i 4: jedno ponavljanje umesto dva, i upozorenje na istek vremena. Mala izmena, bez migracije. Cena: pri kratkim ispadima tester češće vidi grešku | Ostaje kako je: oko 4 ocenjivanja koja padnu u svim pokušajima mogu da potroše ceo limit |
| B4 | **[gate G6]** Spoljna provera `/api/health`? | Da, na 5 minuta: Scout ne može sam da javi da je potpuno stao. Servis biraš ti | Za pad saznaješ od testera |
| B5 | X Premium nalozi: dozvoliti objave preko 280 znakova na Home? | Ne u beti. Jedno pravilo za sve je jasnije, a niko to još nije tražio | Granica od 280 važi za sve |
| B6 | Nesačuvan tekst ostaje u pregledaču do 7 dana i posle odjave. U redu? | Da za betu, uz savet testerima da ne koriste deljene računare | Ostaje 7 dana |
| B7 | Instagram dugme na početnoj već u beti? | Ne. Prvo da se vidi da li Scout za X vredi | Ostaje isključeno |
| B8 | Koliko dugo Scout čeka na OpenAI pre nego što odustane? (Day 87b) Sada 10 minuta, a Vercel prekida posao ranije: Autopilot posle 3, raspored posle 5 minuta. I sam Node, koliko znamo, odustaje posle oko 5 minuta bez odgovora | Skratiti na 80 sekundi po pokušaju, a za Brain ostaviti duže: tada i drugi pokušaj staje u 3 minuta. Ocenjivanje je u merenjima trajalo 15 do 35 sekundi po pozivu; pisanje i Brain nisu mereni, pa broj potvrdi posle probe (B1) | Upozorenje na istek vremena iz B3 se u produkciji verovatno nikad ne šalje, a tester kod zastoja čeka dok ga Vercel ne prekine |

### Provere

| # | Provera | Preporuka i razlog | Ako ne uradiš ništa |
|---|---|---|---|
| BP1 | X konzola: naplaćuju li se u pretragama i autori objava? | Uporedi jednu pretragu sa računom, pa autopilot ispravlja ono što nije tačno | Pretraga i dalje troši testerov limit do 3 puta brže nego što plan prikazuje |
| BP2 | Provera uživo tvojim nalogom (runbook, 4.6), i jedan nacrt odobren pa poništen | Uradi pre prve pozivnice: zaključavanje nacrta nije isprobano na Neonu | Greške prvi vide testeri |
| BP3 | „Private beta“ na `/dev/runs`, internim nalogom, i na 375px | Pogledaj jednom: tu ćeš pratiti testere | Ništa ne staje |
| BP4 | Kako tester prvi put ulazi? Nalog praviš ti, a nigde ne piše kako dobija lozinku (Day 84) | Neka je sam postavi preko „Forgot your password?“; probaj to na razvojnoj grani (AP8). Lozinku ne šalji u poruci. Ako ne radi, promeni prvi korak u `docs/beta/invitation.md` | Prvi tester možda ne može da se prijavi |

## 3. Pre javnog lansiranja

Ceo spisak poslova je u `docs/launch-checklist.md`. Ovde su samo odluke i provere koje traže tebe.

### Odluke

| # | Pitanje | Preporuka i razlog | Ako ne odgovoriš |
|---|---|---|---|
| C1 | **[gate G7]** Kada otvoriti registraciju? | Kad prvi testeri prođu ceo put i bar neki se vraćaju. Ranije nema šta da se meri | Ostaje samo po pozivnici |
| C2 | Koliki dnevni limiti za OpenAI i X za ceo Scout? | Odredi ih iz potrošnje u beti. Kad se potroše, Scout staje svima, i onima koji plaćaju | Ostaju limiti iz bete, koji su mali |
| C3 | Isključiti `SCOUT_TEST_MODE`? | Da, pred lansiranje: dozvoljava samo jedno automatsko skeniranje istovremeno i 100 zahteva ka X-u dnevno za ceo Scout | Automatska skeniranja čekaju jedna druga, a dnevni limit se brzo potroši |
| C4 | Izmeniti Uslove i Privacy Policy, koji kažu „samo po pozivnici“? | Da, pre otvaranja; tekst inače nije tačan. Autopilot može da napiše nacrt | Lansiranje čeka |
| C5 | Founding plan: Starter ili Pro limiti? | Starter: trošak je najviše $4 mesečno po korisniku, umesto $10 | Ne prodaje se |
| C6 | Founding plan: cena i broj mesta? | Cenu odredi posle razgovora sa testerima; do tada nemam osnov za broj. Bez ograničenja mesta, jer nije ugrađeno | Ne prodaje se |
| C7 | Prikazati founding ponudu pre nego što ima cenu? | Ne. Ponuda bez cene samo otvara pitanja | Ostaje skrivena |
| C8 | Sme li da kupi neko kome je pozivnica istekla? | Da. Tako već radi, i to je najbolji trenutak za kupovinu | Dozvoljeno je čim se otvori prodaja |
| C9 | **[gate G5]** Kada uključiti pravu naplatu? | Posle uspešne probe (CP1). Lansiranje može i bez naplate | Ostaje isključena |

### Provere

| # | Provera | Preporuka i razlog | Ako ne uradiš ništa |
|---|---|---|---|
| CP1 | Paddle Sandbox: kupovina, promena plana, otkazivanje, sa founding cenom | Prođi jednom pre G5: posle izmena na Day 67 Paddle je bio samo simuliran. Usput pogledaj founding karticu na `/pricing`, i na 375px (`FOUNDING_PLAN_ENABLED`) | Naplata ostaje isključena |
| CP2 | Prijava, Sandbox kupovina, Settings i Studio sa otvorenom konzolom pregledača | Ako nema poruka „Content Security Policy“, uključi `CSP_ENFORCED` | Zaštita samo prijavljuje, ne blokira |
| CP3 | Neon Auth: spisak dozvoljenih domena | Samo Scout adrese: jedino to štiti linkove u emailovima | Lansiranje čeka |
| CP4 | Izgled sa `NEXT_PUBLIC_REGISTRATION_OPEN=true`, i sa founding sekcijom ako je uključuješ; i na 375px i `/opengraph-image` | Pogledaj lokalno; build sa otvorenom registracijom nije isproban | Lansiranje čeka |

## 4. Kasnije

Ništa odavde ne zadržava betu.

| # | Pitanje | Preporuka i razlog | Ako ne odgovoriš |
|---|---|---|---|
| D1 | Scout za Instagram: ne praviti sada? | Da, ne praviti. Aplikacija, koliko znamo, ne može da komentariše tuđe objave | Ne pravi se |
| D2 | Dozvoliti autopilotu internet da proveri podatke o Meti (P1)? | Ne sada. Izveštaj je predložio da se dozvoli, ali ako prihvatiš D1, nije hitno | P1 ostaje delimično |
| D3 | Koordinacija ostaje u kodu, bez slobodnih AI agenata (P4)? | Da. Tim agenata bi koštao oko $0.34 po pokretanju (procena), a nacrt košta $0.014 | Ostaje u kodu |
| D4 | Dugme od istraživanja do nacrta (P4, korak A)? | Da, ako testeri budu pravili planove. Nema AI troška | Ne pravi se |
| D5 | Nacrt sa automatskom ispravkom (P4, korak C)? | Sačekaj betu: ne zna se da li je nacrtima potrebno | Ne pravi se |
| D6 | **[gate G6]** Nedeljni email, i preko kog servisa? | Ne još. Prvo da se vidi otvaraju li testeri `/review`; trebaju i pristanak i odjava | Ne šalje se |
| D7 | Manji AI model za dva sporedna koraka? | Ne. Ušteda je nekoliko centi mesečno, a cena i kvalitet nisu provereni | Ostaje isključen |
| D8 | Probati kraće razmišljanje modela za odgovore i Studio? | Da, uz B1: moglo bi da smanji trošak pisanja | Ostaje kako je |
| D9 | Čuvati video scenarije? | Ne dok ih ljudi ne koriste; traži migraciju | Ne čuvaju se |
| D10 | Evidencija neizvesnih OpenAI troškova i ručno usklađivanje (Day 66b2, predlozi 2 i 3)? | Ne sada. Ima smisla tek ako OpenAI bude često padao; traži migraciju, odnosno admin ključ | Ne pravi se |
| D11 | Dozvoliti guardu fajlove sa `[` i `]` u putanji? | Da, samo ako tačno takav fajl postoji. Menjaš ti (`scripts/autopilot/rules.ts`), autopilot ne sme | Autopilot ne može da menja dinamičke stranice |
| D12 | Dodati `LEAD_SCOUT_ENABLED=false` u `.env.example`? | Da, sitnica; autopilot ne sme da dira `.env*` | Ništa, i bez toga je isključen |
| D13 | Ograničiti listu prilika na strani Opportunities? Sada učitava sve nove (Day 86) | Ne pre bete: upit je brz, a ne zna se koliko će ih testeri skupljati. Ako se lista oduži, najbolje prvo, uz „Show more“ | Učitavaju se sve; strana je sporija kod korisnika koji ih ne obrađuju |

## 5. Spisak za pregled u pregledaču

Za AP9. **Radi po `docs/qa-session.md`** (Day 83): tamo su priprema, komande, redosled prekidača i sve stranice, sa demo nalozima umesto plaćenog onboardinga. Tabela ispod samo kaže iz kog izveštaja dolazi koja provera.

| Stranica | Šta probati | Izveštaj |
|---|---|---|
| `/`, `/opengraph-image` | Naslov, dužina na telefonu, slika za deljenje | Day 75 |
| `/pricing`, `/no-access` | Nalog koji nikad nije pozvan i nalog sa isteklom pozivnicom | Day 67, 79 |
| Home | Lista prvih koraka i primer misije; dugačka reč ili link bez razmaka | Day 68, 66b3 |
| Home | Prečice, izbor više nacrta, poništavanje | Day 71 |
| Poslednji ekran onboardinga | Primer misije | Day 68 |
| Home, Opportunities, Studio | Napomene uz nacrt; predug tekst ne može da se odobri na Home | Day 69 |
| Studio | Izmeni nacrt bez mreže, osveži stranicu, pa „Restore“ | Day 66b3 |
| `/review` | Obe nedelje, link sa Home | Day 73 |
| `/automations`, `/strategy`, `/autopilot`, meni | Lead Scout se nigde ne pominje | Day 66b1, 79 |

Paneli iz A3 (`/studio`: „Suggest openings“, „Reuse something you wrote“, „Script a short video“) i link sa stranice nekog trenda u Studio imaju svoj deo u tom dokumentu: tamo se gleda samo izgled, a kvalitet teksta tek uz G3.

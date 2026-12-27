# Scout: lista za javno lansiranje

Napisano na Day 77. Ništa odavde nije izvršeno. Lansiranje traži gate **G7** (i G1, G2), a sve što dira produkciju radi vlasnik. Kako se objavljuje kod: `docs/release-runbook.md`.

## 1. Šta znači „registracija je otvorena“

Dva prekidača moraju da se slažu:

| Prekidač | Gde | Šta radi |
|---|---|---|
| Registracija u Neon Auth | Neon konzola | da li nalog za prijavu uopšte može da nastane |
| `NEXT_PUBLIC_REGISTRATION_OPEN=true` | Vercel, važi tek od novog deploya | forma za registraciju, tekstovi na javnim stranicama i ulaz u Scout bez pozivnice |

Kada je otvoreno:

- Nova osoba sa **potvrđenim** emailom dobija pristup na planu Free, bez roka. Upisuje se u `beta_grants` sa `grantedBy = 'self-serve'`.
- Pozivnica i dalje važi i daje besplatan Starter do svog datuma. Kad istekne, tester nastavlja na Free.
- Ne ulaze sami: osobe kojima je pristup opozvan, nalozi sa Scout profilom ali bez pozivnice, interni nalozi sa isteklim pristupom i nalozi u brisanju.
- Ko od ranije ima samo nalog za prijavu, bez Scout profila, ulazi kao nova osoba.
- Besplatan Starter nekome ko se sam registrovao: `beta-grants.ts revoke`, pa odmah `invite`. Sam `invite` odbija jer pristup već postoji, a `extend` ne daje Starter.

Kad se ponovo zatvori, novi ljudi ne mogu da uđu, a postojeći zadržavaju pristup.

## 2. Pre lansiranja

### Odluke i pravni tekst
- [ ] G1: podaci za pravne stranice upisani (Day 66c); nema više teksta u uglastim zagradama
- [ ] **Uslovi (odeljak 3) i Politika privatnosti kažu da je Scout samo po pozivnici.** Uneti nacrt iz `docs/legal/open-registration-draft.md` (Day 87b) u istom deployu koji otvara registraciju, posle pregleda pravnika
- [ ] Tester koji se vrati više od 90 dana posle isteka pozivnice ne može sam da nastavi na Free, a nacrt Uslova to obećava. Ispraviti kod ili tekst (`docs/legal/open-registration-draft.md`, odeljak 1)
- [ ] Politika privatnosti: Lead Scout je u beti isključen, a tekst ga još opisuje (Day 75)
- [ ] Javna kontakt adresa u `lib/site/contact.ts` (sada je prazna, pa stranica Contact nema nijedan kanal)
- [ ] Naslov na početnoj: prihvaćen je i u kodu od Day 87b; pogledati ga u pregledaču, i na 375px

### Beta je pokazala da vredi
- [ ] Prvi testeri (G4) su prošli ceo put: prijava, prvo skeniranje, prvi odgovor. Brojevi su na `/dev/runs`, „Private beta“
- [ ] Najčešći razlozi zbog kojih su testeri stali su rešeni ili svesno ostavljeni

### Novac i kapacitet
- [ ] **Dnevni limiti su zajednički za ceo Scout.** Kad novi korisnici potroše `OPENAI_DAILY_USD_LIMIT` ili `SCOUT_X_DAILY_POST_READ_LIMIT`, Scout staje svima do sutra, i onima koji plaćaju. Odrediti oba broja za očekivan broj prijava
- [ ] Računica: jedan Free nalog sme da potroši najviše $0.50 mesečno na OpenAI i X zajedno. 100 naloga je najviše $50, 1.000 naloga $500. Granica važi po nalogu, ne po osobi: ko obriše nalog i ponovo se registruje dobija novu. To zaustavljaju samo zajednički dnevni limiti
- [ ] `SCOUT_TEST_MODE`: dok je `true`, ceo Scout radi najviše jedno automatsko skeniranje istovremeno i 100 zahteva ka X-u dnevno. Odlučiti da li se isključuje. Kad je isključen, jedina dnevna granica za X je `SCOUT_X_DAILY_POST_READ_LIMIT`
- [ ] Limiti potrošnje u OpenAI i X konzoli, kao poslednja zaštita

### Prijava (Neon konzola)
- [ ] Potvrda emaila je **obavezna**
- [ ] Spisak dozvoljenih domena sadrži samo Scout adrese (Day 76, pitanje 4)
- [ ] Ograničenje broja registracija i prijava je uključeno. Scout nema svoje ograničenje broja novih naloga
- [ ] Emailovi za potvrdu i novu lozinku stižu, i ne završavaju u spamu
- [ ] Zakrpa u `app/auth/[path]/page.tsx` (Day 76, pitanje 2)

### Bezbednost
- [ ] `npx tsx scripts/scan-secrets.ts` i `npm audit --omit=dev` bez otvorenih problema
- [ ] Prijava, Settings i Studio pregledani sa otvorenom konzolom, pa odluka o `CSP_ENFORCED`
- [ ] Opozvani nalozi blokirani i u Neon Auth. Ko sam obriše Scout nalog briše i trag o opozivu, pa bi mogao da se registruje ponovo. Isto važi za pozivnicu opozvanu pre nego što je iskorišćena: posle 90 dana se briše, a sa njom i zabrana

### Nadzor
- [ ] Spoljna provera `/api/health` na 5 minuta (G6)
- [ ] Poznato je ko prvog dana gleda upozorenja i potrošnju

### Naplata
- [ ] Lansiranje može i bez naplate: stranice tada govore da plaćeni planovi još nisu u prodaji
- [ ] Ako se uključuje Paddle Live (G5), prvo izmeniti rečenice „Paid plans aren't on sale yet“ i „Planned pricing“ (`app/page.tsx`, `app/pricing/page.tsx`, `lib/site/landing.ts`) i Uslove

## 3. Pregled pre otvaranja (lokalno ili na probnom okruženju)

Sa `NEXT_PUBLIC_REGISTRATION_OPEN=true`, na računaru i na 375px:

- [ ] `/`, `/pricing`, `/contact`, footer i slika za deljenje kažu „open beta“, a dugmad vode na `/auth/sign-up`
- [ ] Na `/auth/sign-up` se vidi rečenica o uslovima, a linkovi su ispod forme
- [ ] Registracija bez potvrđenog emaila završava na „Verify your email first“; posle potvrde ulazi u onboarding
- [ ] Opozvan nalog i dalje završava na `/no-access`

## 4. Otvaranje

Redosled je bitan: prvo kod, pa Neon. Tako niko ne napravi nalog koji Scout još ne prima.

1. [ ] Rezervna kopija (runbook, 4.2)
2. [ ] `npx tsx --conditions react-server scripts/ops/beta-grants.ts missing`: nalozi sa ovog spiska neće moći sami da uđu. Kome treba pristup, dati mu ga sada
3. [ ] U Vercelu `NEXT_PUBLIC_REGISTRATION_OPEN=true`
4. [ ] `npx tsx scripts/ops/check-deploy-config.ts --from "D:/secure/prod.env" --public-launch`. Bez `--public-launch` otvorena registracija se prijavljuje kao greška, namerno
5. [ ] Novi deploy
6. [ ] U Neon konzoli otvoriti registraciju
7. [ ] Probna registracija novom adresom: potvrda emaila, onboarding, plan Free u Settings. Skeniranje troši pravi novac

## 5. Prvi dan

Na `/dev/runs`:

- [ ] lanac `landing_view` → `hero_cta_click` → `signup_completed` → `onboarding_completed` → `first_scan_completed` → `first_useful_recommendation`. Pregledi i klikovi su anonimni, pa se ne mogu vezati za naloge
- [ ] potrošnja danas u odnosu na dnevni limit
- [ ] neuspela skeniranja

„Private beta“ pregled broji samo pozvane testere (i one koji su posle pozivnice nastavili na Free), ne i one koji su se sami registrovali.

## 6. Ako nešto krene loše

| Šta | Kako | Kada važi |
|---|---|---|
| Zaustaviti nove naloge | zatvoriti registraciju u Neon konzoli | odmah, ali ko već ima nalog za prijavu ulazi u Scout dok se ne uradi i sledeći red |
| Vratiti tekstove i ulaz samo sa pozivnicom | `NEXT_PUBLIC_REGISTRATION_OPEN` prazno, pa deploy | posle deploya |
| Zaustaviti jednog korisnika | `beta-grants.ts revoke` | na njegov sledeći zahtev |
| Zaustaviti svu potrošnju | limit na nuli u OpenAI i X konzoli | odmah |

## 7. Instagram dugme

`INSTAGRAM_WAITLIST_ENABLED=true` (čita se pri buildu) dodaje na početnu pitanje „Would you use Scout for Instagram?“. Ne zavisi od lansiranja i sme da se uključi ranije.

- Broji klikove (`instagram_waitlist_click` na `/dev/runs`). Ne čuva ko je kliknuo, a ista osoba može kliknuti više puta, pa je to gruba mera interesovanja.
- Dok je registracija zatvorena, posle klika nudi formu za zahtev, gde osoba može da ostavi email i pomene Instagram.
- Tekst kaže da se verzija za Instagram ne pravi. Ako se to promeni, izmeniti `INSTAGRAM` u `lib/site/landing.ts`.

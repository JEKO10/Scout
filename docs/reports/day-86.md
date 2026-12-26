# Day 86: Performanse

**Status:** gotovo u kodu; prijava, odjava, podešavanja naloga i meni čekaju tvoju proveru u browseru
**Commit:** 8b49cf8 na grani autopilot
**Reviewer:** PASS (posle 1 runde), sa 5 manjih primedbi. Sve su ispravljene i prošle provere, ali ih reviewer nije ponovo gledao.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema novih funkcija, prekidača ni paketa. Ima jedna nova migracija (56).

## Šta je urađeno

### Baza

Mereno sa `EXPLAIN ANALYZE` na `scout_test`, sa 12 izmišljenih korisnika, 36.000 pronađenih objava, 7.200 zapisa o AI trošku, 3.600 leadova i 3.600 prilika. To je lokalni Postgres: vremena na Neonu biće drugačija, a važniji je broj pročitanih redova.

| Gde | Pre | Posle |
|---|---|---|
| Prosečna cena ocenjivanja (Home i svako skeniranje) | 7.200 redova, 1,51 ms | 600 redova, 0,26 ms |
| Čišćenje odbačenih objava (svako pokretanje rasporeda, kad nema šta da se briše) | 36.000 redova, 5,76 ms | 0 redova, 0,02 ms |
| Brisanje 500 pronađenih objava | 85,1 ms | 10,9 ms |
| Ocenjivanje 20 objava | 43 upita | 24 upita |
| Trendovi uz 300 prilika | 8,1 ms | 6,8 ms |

- Prva stavka je čitala trošak **svih** korisnika da bi izračunala prosek za jednog. Rezultat je isti.
- Ocene jednog skeniranja sada se čuvaju jednim upitom, umesto jednim po objavi. Na Neonu je svaki upit poseban odlazak do baze.
- Zato bi jedan neispravan znak u odgovoru modela mogao da obori čuvanje svih ocena tog skeniranja, koje su već plaćene. Reviewer je to našao; takvi znakovi se sada uklanjaju, a novi test to potvrđuje.
- Overview je učitavao ceo radni prostor (oko 257 KB za probnog korisnika), a sada samo ono što prikazuje. Koliko je to sada, nije mereno.

### JavaScript po strani

Biblioteka za prijavu (Neon Auth) učitavala se na svakoj strani, i na javnim. Sada je tu odmah samo na stranama za prijavu i nalog. Na stranama aplikacije stiže posle sadržaja, zbog menija naloga; na javnim je više nema.

Prvo učitavanje, iz izveštaja builda, **bez kompresije**. Kompresovana veličina nije merena.

| Strana | Pre | Posle |
|---|---|---|
| `/` | 1.393 KB | 508 KB |
| `/pricing` | 1.415 KB | 530 KB |
| `/privacy` | 1.386 KB | 501 KB |
| `/dashboard` (Home) | 1.443 KB | 563 KB |
| `/opportunities` | 1.420 KB | 540 KB |
| `/studio` | 1.421 KB | 541 KB |
| `/onboarding` | 1.432 KB | 547 KB |
| `/dashboard/overview` | 1.411 KB | 531 KB |
| `/auth/[path]` | 1.386 KB | 1.396 KB (malo više) |
| `/account/[path]` | 1.447 KB | 1.462 KB (malo više) |

Na stranama aplikacije tih oko 0,9 MB nije nestalo, nego je odloženo.

### Pregledano i ostavljeno

- Lista prilika, brojači, neocenjene objave i dnevni događaji već su brzi (ispod 0,3 ms), pa nisu dobili indeks.
- Home šalje 45 upita, od toga 40 različitih: trendovi se čitaju tri puta, a još tri stvari po dva puta. Broj ne raste sa količinom podataka. Spajanje bi tražilo veću izmenu Home-a.
- Brisanje teme (oko 7 ms) ili praćenog naloga (oko 2 ms) prolazi kroz sve objave, ali se dešava retko.
- Lista prilika učitava sve nove prilike, bez granice. To menja šta korisnik vidi, pa odlučuješ ti (D13).

## Promenjeni fajlovi

- Novo: `app/account/layout.tsx`, `components/account/AccountMenu.tsx`, `components/account/AccountMenuButton.tsx`, `lib/beta/limits.ts`, migracija `20261226232430_performance_indexes` i njen rollback, `tests/day86.test.ts`, ovaj izveštaj
- Baza: `db/schema.ts`, `db/queries/aiUsage.ts`, `db/queries/opportunities.ts`, `db/queries/scoutCandidates.ts`, `services/opportunities/rankCandidates.ts`
- Strane: `app/layout.tsx`, `app/providers.tsx`, `app/auth/layout.tsx`, `app/dashboard/overview/page.tsx`, `app/globals.css`, `components/AppHeader.tsx`, `components/marketing/BetaRequestForm.tsx`, `lib/beta/request.ts`
- Dokumenti: `docs/release-runbook.md`, `docs/merge-plan.md`, `docs/owner-decisions.md`, `docs/roadmap.md`, `docs/autopilot/STATE.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1279/1279 (10 novih) |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | bez grešaka |
| `guard.ts migrate-test` | migracija 56 primenjena na `scout_test` |
| `guard.ts rollback-check` | 56 → 55 → 56, šema na kraju ista |

Prvih pet je pokrenuto na konačnom kodu. Poslednje dve su pokrenute pre ispravki posle reviewera, koje migraciju nisu menjale. Veličine strana su iz builda pre tih ispravki; one ne menjaju kod koji ide u browser.

Novi testovi proveravaju broj redova i upita, nikad milisekunde.

## Čeka produkciju (migracije, env promenljive, flagovi)

- **Migracija 56**, `20261226232430_performance_indexes`: dva nova indeksa, bez promene podataka. Rollback postoji i proveren je lokalno. Dok se indeksi prave, upis u te dve tabele kratko čeka.
- Produkciju tako čeka 10 migracija (47–56), po poslednjem zabeleženom deployu. Tabela u `docs/release-runbook.md` je dopunjena.
- Nema novih env promenljivih ni prekidača.

## Otvorena pitanja za vlasnika

Nova odluka: **D13** u `docs/owner-decisions.md`, granica za listu prilika.

Uz pregled u browseru (`docs/qa-session.md`, posle AP8) proveri i ovo, jer je promenjeno kako se učitava biblioteka za prijavu:

1. Prijava preko linka sa `?redirectTo=`: posle nje moraš da stigneš na pravu stranu.
2. Odjava iz menija naloga, i odjava sa `/no-access`.
3. Podešavanja naloga: kartice se vide, a poruke posle čuvanja se pojave.
4. Meni naloga na 375px: ne sme da pomera zaglavlje dok se učitava.
5. Ako ti je sistem u tamnom režimu: forme za prijavu i nalog su sada uvek svetle, kao ostatak Scout-a. To je vidljiva promena.

## Rizici i ograničenja

- Ništa nije isprobano u pravom browseru. Najveći rizik su prijava i odjava, iz spiska iznad.
- Meni naloga se pojavi trenutak posle strane. Dotle na njegovom mestu stoji link ka podešavanjima.
- Ako čuvanje ocena ipak padne, sada padaju sve ocene tog skeniranja, a ne samo jedna. Objave ostaju neocenjene i sledeće skeniranje ih ponovo ocenjuje, uz novi trošak.
- Grana se šalje na GitHub kao rezerva. Dok ne proveriš AP1, ne zna se da li Vercel od nje pravi Preview nad produkcionom bazom.

## Sledeće

Autopilot nema više šta da radi bez tebe. Ostali su Day 66c i 66d (čekaju G1) i provera podataka o Meti (P1). Počni od AP1 i AP2 iz `docs/owner-decisions.md`.

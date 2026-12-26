# Day 77: Spremnost za javno lansiranje (flagovi isključeni)

**Status:** gotovo, uz pregled u pregledaču koji čeka tebe
**Commit:** cb1ae90 na grani autopilot
**Reviewer:** PASS u prvoj rundi, sa osam manjih primedbi. Posle toga su primedbe sređene u kodu ili upisane u listu za lansiranje. Te dopune reviewer nije ponovo gledao; pokrivene su testovima i proverama ispod.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju, X-u, Slack-u ni Paddle-u. Nema migracije ni novih paketa. Prethodni ciklus je prekinut usred ove stavke, pa je ovaj nastavio njegov rad.

## Šta je urađeno

**1. Registracija bez pozivnice**, iza `NEXT_PUBLIC_REGISTRATION_OPEN` (isključeno). Kad se otvori:
- nova osoba sa potvrđenim emailom ulazi na planu Free
- pozivnica i dalje daje besplatan Starter, a kad istekne, tester nastavlja na Free sa istim nalogom
- opozvani, interni nalozi sa isteklim pristupom i nalozi u brisanju ne ulaze sami

Javne stranice tada govore „open beta“ i vode na registraciju. Dok je isključeno, pristup radi kao do sada.

**2. Instagram dugme**, iza `INSTAGRAM_WAITLIST_ENABLED` (isključeno). Pitanje na početnoj broji klikove i ne čuva ko je kliknuo. Pre klika piše da se verzija za Instagram ne pravi i da dugme ne traži email.

**3. Lista za lansiranje:** `docs/launch-checklist.md`. Provera pre objavljivanja i dalje prijavljuje otvorenu registraciju kao grešku, osim uz `--public-launch`.

**4. Dve greške nađene u nedovršenom radu i ispravljene:**
- Kad nova osoba pošalje više zahteva odjednom, neki su bili pogrešno odbijeni. Test to sada ponavlja 40 puta; pre ispravke je padao.
- Slika za deljenje je rušila build.

**5. Beta pregled na `/dev/runs`:** tester koji posle pozivnice nastavi na Free vodi se kao aktivan, a ne kao „Access ended“.

## Promenjeni fajlovi

- Novo: `app/auth/layout.tsx`, `components/marketing/InstagramWaitlist.tsx`, `docs/launch-checklist.md`, `tests/day77.test.ts`
- Pristup: `services/beta/access.ts`, `lib/beta/access.ts`, `db/queries/betaGrants.ts`, `db/queries/betaOverview.ts`, `services/billing/account.ts`, `actions/billing.ts`, `db/schema.ts` (samo komentar)
- Stranice i tekstovi: `lib/site/landing.ts`, `lib/auth/registration.ts`, `app/page.tsx`, `app/pricing/page.tsx`, `app/contact/page.tsx`, `app/no-access/page.tsx`, `app/opengraph-image.tsx`, `app/providers.tsx`, `app/globals.css`, `SiteFooter.tsx`, `PricingPlans.tsx`
- Ostalo: `lib/features.ts`, `lib/analytics/events.ts`, `scripts/ops/check-deploy-config.ts`, `scripts/ops/beta-grants.ts` (`list` pokazuje ko je dao pristup), `docs/release-runbook.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1164/1164, od toga 16 novih |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan, sa isključenim flagovima |
| build sa otvorenom registracijom | nije pokretan |
| `drizzle-kit check` | nije pokretan, šema nije menjana (samo komentar) |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `NEXT_PUBLIC_REGISTRATION_OPEN`: ostaje prazno do G7. Redosled otvaranja je u listi, odeljak 4.
- `INSTAGRAM_WAITLIST_ENABLED`: ne zavisi od lansiranja, sme ranije.
- Oba se čitaju pri buildu, pa promena traži novi deploy.

## Otvorena pitanja za vlasnika

1. **Pre lansiranja izmeniti Uslove (odeljak 3) i Politiku privatnosti:** i dalje kažu da je Scout samo po pozivnici. Nije blokada za betu; ide uz Day 66c.
2. **Pogledaj otvoreno stanje lokalno** sa `NEXT_PUBLIC_REGISTRATION_OPEN=true`, i na 375px. Šta tačno: lista, odeljak 3.
3. **Da li uključiti Instagram dugme već u beti?** Pogledaj ga prvo sa `INSTAGRAM_WAITLIST_ENABLED=true`.

## Rizici i ograničenja

- **Dnevni limiti za OpenAI i X su zajednički.** Nalet novih korisnika može da zaustavi Scout svima do sutra, i onima koji plaćaju.
- Mesečna granica od $0.50 za Free važi po nalogu. Ko obriše nalog i registruje se ponovo dobija novu.
- Scout nema svoje ograničenje broja novih naloga; oslanja se na Neon Auth.
- Trag o opozivu nestaje ako osoba sama obriše nalog, ili 90 dana posle opoziva pozivnice koja nije iskorišćena. Zato opozvane treba blokirati i u Neon Auth.
- Ista osoba može više puta da klikne na Instagram dugme, pa je broj gruba mera.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 78: Trend-to-Content i Hook Generator, iza isključenog flaga.

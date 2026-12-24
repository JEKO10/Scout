# Day 67: Spremnost naplate u sandbox-u

**Status:** gotovo
**Commit:** eab6e19 na grani autopilot
**Reviewer:** PASS (posle 1 runde ispravki)

Produkcija nije dirana. Nije bilo pravih poziva ka Paddle-u, OpenAI-ju ni X-u: Paddle je u testovima lažan. **Prava kupovina u Paddle Sandbox-u nije urađena** i čeka vlasnika. Nema migracije ni novih paketa.

Osnova (potpisani webhook, checkout, promena plana, otkazivanje) postoji od Day 23. Ovde su dodati founding plan i put od beta pozivnice do plaćenog plana, i ispravljene su greške nađene usput.

## Šta je urađeno

**1. Founding plan** (`lib/billing/founding.ts`)
- To je ponuda, a ne novi plan: posebna Paddle cena koja daje limite postojećeg plana. Predlog je Starter. Zato nema migracije ni drugog skupa limita.
- Cena je placeholder (`null`). Dok je vlasnik ne upiše, ne može da se prodaje za pravi novac.
- Isključen je dok `FOUNDING_PLAN_ENABLED` nije `true`. Ko ga je kupio, zadržava ga i kad se ponuda zatvori.

**2. Paddle Live ima svoj prekidač.** Ranije su live ključevi sami otvarali prodaju. Sada je potreban i `PADDLE_LIVE_ENABLED=true` (gate G5). Webhook, portal i otkazivanje ne zavise od njega.

**3. Od pozivnice do plaćenog plana**
- Tester sa besplatnim Starter-om nije mogao da kupi Starter, jer je stranica pisala „Your plan“. Sada može, uz napomenu da naplata počinje odmah.
- Tester kome je pozivnica istekla nije mogao da dođe do kupovine. Sada može da plati i vraća se na isti nalog. Scout mu je do tada zatvoren kao i pre.
- Ko više nema pristup, i dalje može da otvori svoj Paddle portal, da ne bi plaćao bez načina da otkaže. Nalog kome je pristup opozvan ne može da kupi.

**4. Otkazivanje i istek**
- Tekst više ne obećava uvek „Free“. Kaže šta stvarno sledi: Free, besplatni Starter iz pozivnice ili kraj pristupa.
- Dok je pretplata pauzirana, nova kupovina se odbija.
- Istekla pozivnica se ne briše dok postoji pauzirana pretplata. Ranije bi korisnik posle nastavka plaćao bez pristupa.

**5. Webhook**
- Dva događaja obrađena istovremeno mogla su da ostave pogrešan plan, npr. trajan Pro posle otkazivanja. Plan se sada računa iz sačuvanih pretplata, u istoj transakciji, uz zaključan red profila.
- Kad se ID cene zameni novim, postojeći pretplatnici zadržavaju plan.
- Ako konfiguracija cena nedostaje, webhook vraća grešku i Paddle ponavlja slanje. Ranije bi kupac platio i ostao na Free.
- Novo upozorenje `unknown_price`: pretplata je prešla na cenu koju Scout ne poznaje.

## Promenjeni fajlovi

- Novo: `lib/billing/founding.ts`, `tests/day67.test.ts`
- Naplata: `actions/billing.ts`, `db/queries/billing.ts`, `lib/billing/pricing.ts`, `lib/paddle/binding.ts`, `lib/paddle/config.ts`, `services/billing/account.ts`, `services/billing/alerts.ts`, `services/billing/paddleWebhook.ts`
- Pristup: `db/queries/betaGrants.ts`, `lib/auth/session.ts`, `lib/features.ts`, `services/beta/access.ts`
- Prikaz: `app/globals.css`, `app/no-access/page.tsx`, `app/pricing/page.tsx`, `components/billing/PlanBilling.tsx`, `components/billing/SubscriptionActions.tsx`, `components/pricing/PricingPlans.tsx`
- Objavljivanje: `scripts/ops/check-deploy-config.ts`, `docs/release-runbook.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `tests/day67.test.ts` | 18/18 |
| `tests/billing.test.ts` | 15/15 |
| `npm test` (lokalni `scout_test`) | 983/983, posle ispravki iz review-a. Zatim je u `day67.test.ts` skraćen jedan izmišljeni token (guard ga je prijavio kao mogući ključ) i ponovljen samo taj fajl |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | uspešan, šema nije menjana |
| Kupovina u Paddle Sandbox-u | nije rađena, čeka vlasnika |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- Ostaju isključeni: `PADDLE_LIVE_ENABLED` (G5), `FOUNDING_PLAN_ENABLED`. Provera pre objavljivanja sada javlja grešku ako su uključeni.
- Nova opciona promenljiva: `NEXT_PUBLIC_PADDLE_FOUNDING_PRICE_ID`. Mora da ostane podešena dok ima founding pretplatnika.

## Otvorena pitanja za vlasnika

1. **Founding plan:** koja je cena i da li daje limite Starter-a (predlog) ili Pro-a? Starter dozvoljava najviše $4 mesečno troška po korisniku, a Pro $10. Da li postoji ograničen broj mesta? To sada nije ugrađeno.
2. **Kupovina posle isteka pozivnice:** sada je dozvoljena čim se otvori checkout. Da li se slažeš?
3. **Provera u sandbox-u:** napraviti founding cenu u Paddle Sandbox-u, uključiti flag lokalno i proći kupovinu, promenu plana i otkazivanje. Na 375px pogledati founding karticu na `/pricing` i stranicu `/no-access`.

## Rizici i ograničenja

- Ako Paddle nikad ne uspe da isporuči događaj o otkazivanju, plan ostaje aktivan. Periodično poređenje sa Paddle-om ne postoji.
- U privatnoj beti korisnik koji otkaže posle isteka pozivnice gubi pristup, a ne prelazi na Free. Tekst to sada kaže, a pravilo je iz Day 65.
- Sitnice iz review-a (P3) koje nisu ispravljene, sve na `/pricing`: nalog sa pauziranom pretplatom i dalje vidi dugme za kupovinu (server ga odbija uz objašnjenje), a nalog sa isteklom pozivnicom vidi „Open dashboard“ i, dok je checkout zatvoren, „Join the waitlist“. Oba ga vraćaju na `/no-access`, bez upisa na listu.
- Ko pređe sa founding cene na Pro, ne može kroz Scout da je vrati. Potvrda ga na to upozorava.

## Sledeće

Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 68: Onboarding to first value.

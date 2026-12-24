# Day 66b1: Lead Scout isključen za privatnu betu

**Status:** gotovo
**Commit:** `0a626e3` na grani autopilot
**Reviewer:** PASS (posle 0 rundi popravki; dve P2 primedbe ipak ispravljene pre commita)

Day 66b je podeljen na 66b1 (ovo), 66b2 (obračun OpenAI rezervacija) i 66b3 (lokalno čuvanje nacrta i prelom dugih reči na Home karticama).

## Šta je urađeno

Novi serverski prekidač `LEAD_SCOUT_ENABLED` (`lib/features.ts`, `leadScoutEnabled()`), po istom modelu kao Competitor Intelligence iz Day 65. Uključen je samo ako je vrednost tačno `"true"`. U betu su svi nalozi beta nalozi, pa „isključeno globalno“ znači „isključeno za beta naloge“. To važi i za interne naloge u produkciji.

Kada je isključen:

- **Ništa novo se ne procenjuje.** Skeniranje ne proverava namere kupovine (`classifyLeads`) i ne šalje AI poziv. Kandidati ostaju neoznačeni, pa se proveravaju kad se prekidač uključi. Predlog i čuvanje profila kupca (`suggestIcp`, `saveIcp`) odbijaju se pre AI poziva.
- **Stranice:** `/leads` i `/crm` vraćaju 404 pre bilo kakvog čitanja. `/crm/[id]` vraća 404 jer `getCrmLead` ništa ne čita (vidi pitanje 1). Linkovi „Lead Scout“ i „CRM“ su sklonjeni iz menija.
- **CRM:** čuvanje, status, beleške, follow-up i „kontaktirao sam“ se odbijaju. **Brisanje leada i beleške i dalje radi.**
- **Home i Daily Mission:** nema lead kartica ni follow-upova. Prazna traka „Convert“ (koja je vodila na Lead Scout) se ne prikazuje. Odluke na lead kartici koja je ostala otvorena u tabu se odbijaju. Stavke automatizacija o leadovima se ne nude.
- **Autopilot:** novi plan nema korake za leadove ni „setup_leads“. Sačuvani koraci o leadovima prikazuju se kao nedostupni, bez autora i bez linka.
- **Scout Team:** „lead brief“ ne može da se pokrene niti da radi. Research brief ne dobija broj leadova, a sačuvani briefovi ne prikazuju činjenice iz Lead Scouta ili CRM-a.
- **Automatizacije:** okidači `high_intent_lead` i `followup_due` ne mogu da se naprave, menjaju ni uključe (isključivanje i brisanje rade). Postojeće automatizacije na tim okidačima ne nalaze ništa. Akcije `save_lead` i AI odgovor za lead se preskaču. Builder i šabloni ne nude te okidače.
- **Scheduler:** pokreće skeniranje i automatizacije, a oba su zatvorena gore. Drugih lead poslova nema.
- **Ostalo:** growth plan ne vidi brojeve leadova, AI ne dobija modul „leads“, a zadatak sa tim modulom se odbacuje. Stari zadaci ne vode na `/crm`. Radar ne označava „mogući kupac“. Content ideje ne dobijaju probleme iz leadova. Prompt za odgovor ne dobija kontekst leada.

Namerno nije dirano: brisanje naloga, retencija i X compliance i dalje vide sačuvane leadove. Prekidač ništa ne briše. Ostaje i `profile.leadProfile`, korisnikov opis sopstvene ponude koji koriste drugi promptovi; to nije procena trećih lica. `conversationLeadStates` takođe ostaje, jer samo sakriva ili zadržava razgovore.

## Promenjeni fajlovi

- Prekidač: `lib/features.ts`
- Lead Scout servisi: `services/leads/classify.ts`, `services/leads/icp.ts`, `services/leads/crm.ts`, `actions/leads.ts`
- Upiti: `db/queries/crm.ts`, `db/queries/leads.ts`, `db/queries/inbox.ts`, `db/queries/agentTasks.ts`, `db/queries/strategy.ts`, `db/queries/opportunities.ts`, `db/queries/content.ts`
- Stranice i UI: `app/leads/page.tsx`, `app/crm/page.tsx`, `app/automations/page.tsx`, `app/strategy/page.tsx`, `components/AppHeader.tsx`, `components/AppNav.tsx`, `components/automations/AutomationBuilder.tsx`
- Indirektni tokovi: `services/briefing/dailyBriefing.ts`, `services/inbox/inbox.ts`, `lib/autopilot/plan.ts`, `lib/autopilot/tasks.ts`, `services/autopilot/autopilot.ts`, `services/autopilot/tasks.ts`, `lib/automations/types.ts`, `services/automations/engine.ts`, `services/automations/manage.ts`, `lib/strategy/types.ts`, `services/strategy/strategist.ts`
- Objavljivanje: `scripts/ops/check-deploy-config.ts` (`LEAD_SCOUT_ENABLED` mora biti isključen; skripta je samo izmenjena, nije pokretana), `docs/release-runbook.md`
- Testovi: `tests/day66b1.test.ts` (novo, 15 testova), `tests/setup/env.ts` (prekidač uključen u testovima, kao kod Day 65), `tests/day64.test.ts` (provera deploy konfiguracije: nova promenljiva je postavljena na `"false"` kao Day 65 prekidači i dodata u proveru „uključeno je greška“, čime je test strožiji)

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

Sve je pokrenuto u ovom ciklusu, na lokalnoj `scout_test` bazi:

| Provera | Rezultat |
|---|---|
| `npm test` (ceo paket) | 934/934 |
| `tests/day66b1.test.ts` | 15/15 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check`, migracije | nije potrebno: šema nije menjana |

Tokom rada je jednom pao `day64` test za deploy konfiguraciju, jer test okruženje sad uključuje Lead Scout. Ispravljeno je kako je opisano gore.

Nije bilo pravih OpenAI ni X poziva. Provera u pregledaču nije rađena (dev server nije dozvoljen u autopilotu), pa vlasnik treba da pogleda meni, Home i Automations sa isključenim prekidačem.

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija.
- `LEAD_SCOUT_ENABLED` treba da ostane bez vrednosti ili `false` u Vercelu. Podrazumevano je isključen, pa ništa ne treba podešavati. Deploy provera ga sada prijavljuje kao grešku ako je uključen.
- `.env.example` nije ažuriran, jer autopilot ne sme da dira `.env*` fajlove. Predlog vlasniku: dodati `LEAD_SCOUT_ENABLED=false`.
- Lokalno se Lead Scout vidi samo uz `LEAD_SCOUT_ENABLED=true`.

## Otvorena pitanja za vlasnika

1. **Guard ne dozvoljava commit fajlova sa `[` ili `]` u putanji** (`scripts/autopilot/rules.ts`, `commitPathProblem`). Takve su sve dinamičke Next.js rute (`app/crm/[id]/page.tsx`, `app/studio/[id]/...`). Ovde je to zaobiđeno zatvaranjem upita koji stranica koristi. Buduće stavke koje moraju da menjaju dinamičku rutu biće blokirane. Predlog: guard da prihvata uglaste zagrade kad tačno takav fajl postoji, ili da prihvata putanje u formatu `:(literal)`.
2. Day 66 pitanje 7 (da li X dozvoljava ocenjivanje potencijalnih kupaca) i dalje odlučuje kada se `LEAD_SCOUT_ENABLED` sme uključiti.

## Rizici i ograničenja

- Prioritet za lead sačuvan pre isključivanja ostaje u Daily Mission do kraja tog lokalnog dana, kao red bez teksta i linka. Sutradan nestaje.
- Kartica razgovora na Home može i dalje da prikaže razlog zadržavanja „Lead Scout advises not engaging…“, iz ranije sačuvanih leadova. Zadržavanje je namerno, ali tekst pominje isključenu funkciju.
- Tekstovi pomoći (Automations, Growth Strategy) i marketinška stranica i dalje pominju leadove i Lead Scout. Day 65 je isto ostavio za Competitor Intelligence.
- Dva gejta u `actions/leads.ts` (`startLeadReplyAction`, `leadOpenedAction`) nemaju svoj test. Servisi iza njih su testirani.
- Opcija „lead brief“ u Scout Teamu se i dalje prikazuje, sa porukom da u planu nema mogućeg kupca.

## Sledeće

Day 66b2: obračun OpenAI rezervacija (rezervacija se oslobađa samo kad je sigurno da ništa nije naplaćeno), sa testovima za svaki slučaj i procenom koliko neizvesni ishodi mogu da potroše od testerovih $4.

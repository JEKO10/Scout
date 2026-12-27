# Day 87b: Prihvaćene odluke u kodu

**Status:** gotovo
**Commit:** 14237ed na grani autopilot
**Reviewer:** PASS (u prvoj rundi, sa pet manjih primedbi). Tri su ispravljene, a dve su samo zapisane: potrošnja pretrage pri kraju meseca i povratak testera posle 90 dana. Te ispravke reviewer nije ponovo gledao; prošle su sve provere ispod.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u.

## Šta je urađeno

Odobrenje: tvoja beleška od 27. 12. u STATE.md.

| Odluka | Šta je sada u kodu |
|---|---|
| **A1** | Naslov: „The X conversations worth joining, with replies in your voice one tap away.“ Ispravljena je i epizoda 16 |
| **A5** | Odgovor pri ocenjivanju ima najviše 5.000 tokena (bilo 8.000), pa se po pozivu rezerviše $0.27 umesto $0.36. Procene: pisanje $0.025, izmena $0.015, uvid u trend $0.035, strategija $0.07. Najgori slučaj za Brain u obračunu je $0.515 |
| **B3** | Neuspeo OpenAI poziv ponavlja se jednom umesto dva puta. Ocenjivanje koje padne u svim pokušajima sada zadrži najviše $0.54, ranije $1.09. Upozorenje se šalje i kad OpenAI ne odgovori na vreme ili prekine odgovor na pola |
| **C4** | Nacrt teksta u `docs/legal/open-registration-draft.md`. Stranice nisu menjane |

### Greška nađena usput i ispravljena

Sa manjim limitom od 5.000 jedan postojeći test je pao, i to s razlogom. Korisniku kome je mesec skoro potrošen, skeniranje bi ponekad prošlo a da ništa ne pročita sa X-a: za ocenjivanje bi se čuvalo malo previše, pa za X ne bi ostalo ni za jednu stranu. Sada se za do četiri objave čuva manji iznos, pa ostaje i za čitanje (`planScan`).

## Promenjeni fajlovi

- Kod: `lib/ai/client.ts`, `lib/ai/limits.ts`, `lib/billing/economics.ts`, `lib/billing/simulation.ts`, `lib/site/landing.ts`, `services/content/studio.ts`, `services/inbox/inbox.ts`, `services/opportunities/scoringBudget.ts`, `services/strategy/strategist.ts`, `services/trends/insight.ts`
- Testovi: novo `tests/day87b.test.ts` (9). U `day47`, `day48` i `day75` promenjene su očekivane vrednosti po odlukama. U `day64` je jedan test podeljen na dva: provera manjeg odgovora sada ima svoj slučaj
- Dokumenti: novo `docs/legal/open-registration-draft.md`; izmenjeno `docs/content/episodes.md`, `docs/cost-model.md`, `docs/launch-checklist.md`, `docs/merge-plan.md`, `docs/owner-decisions.md`, `docs/release-runbook.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, na konačnom kodu | 1289/1289 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan: šema nije menjana |

**Brisanje iz lokalne baze `scout_test`:** jedno moje pokretanje testa prekinulo se pre čišćenja i ostavilo redove. Pregledao sam ih i obrisao samo njih, po id-jevima: tri test profila sa svim njihovim podacima, njihove tri dozvole i 10 događaja, dva izmišljena X naloga i dva dnevna brojača za 27. 12. `zLeftovers` posle toga prolazi.

## Čeka produkciju (migracije, env promenljive, flagovi)

Nema migracija, promenljivih ni prekidača. Sve ovo važi čim se kod objavi.

## Otvorena pitanja za vlasnika

1. **B8 (novo): koliko dugo Scout čeka na OpenAI?** Sada 10 minuta, a Vercel prekida Autopilot posle 3 i raspored posle 5. Zato se upozorenje na istek vremena u produkciji verovatno neće slati. Predlog: 80 sekundi po pokušaju, a za Brain duže. Nije bilo među odobrenim izmenama, pa nije urađeno.
2. **Pre javnog lansiranja:** tester koji se vrati više od 90 dana posle isteka pozivnice ne može sam da nastavi na Free, a nacrt Uslova to obećava. Predlog: ispraviti kod. Upisano u listu za lansiranje.

## Rizici i ograničenja

- Odgovor pri ocenjivanju duži od 5.000 tokena se prekida, plaća i ocenjuje ponovo. Najduži izmeren je 2.953 (37 poziva), pa je uzorak mali.
- Pri kratkim ispadima OpenAI-ja korisnik češće vidi grešku. To je prihvaćena cena odluke B3.
- Poslednjih 2,5 centa budžeta za pisanje više ne pokreće Content Studio.
- Pri kraju meseca pretraga tema može da potroši ono što je čuvano za ocenjivanje, jer jedna pretraga košta do $0.15. Mesečni limit i dalje važi. Postojalo je i ranije, a sada se javlja i u jednom uskom rasponu preostalog novca više. Rešava se uz BP1.
- Novi naslov nije pogledan u pregledaču: potrebna provera vlasnika, i na 375px.
- Nacrt pravnog teksta nije pregledao pravnik.

## Sledeće

Day 88: objave za X i najava bete. Zatim Day 89: pitanja i odgovori.

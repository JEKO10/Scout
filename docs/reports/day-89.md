# Day 89: Pitanja i odgovori za osnivača

**Status:** gotovo
**Commit:** 0c0f25e na grani autopilot
**Reviewer:** PASS (u drugoj rundi). U prvoj je našao 7 primedbi, u drugoj još 4 manje. Sve su ispravljene; te poslednje 4 ispravke nije ponovo gledao.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Kod aplikacije nije menjan i ništa nije objavljeno.

## Šta je urađeno

- **`docs/content/faq.md`** (novo), na engleskom: 28 pitanja koja će ljudi postavljati u odgovorima i porukama. Teme su: šta Scout radi, cena, objavljivanje, pravila X-a, podaci, AI i šta još ne postoji.
  - Svako pitanje ima kratak odgovor za javno, ispod 280 znakova. Većina ima i duži za poruku.
  - Ispod svakog piše na čemu počiva u kodu i šta ne treba reći.
  - Na početku je spisak odgovora kojima nešto fali od tebe, a na kraju šta da proveriš kad se promeni prekidač, cena ili pravna strana.
- **`docs/owner-decisions.md`**: četiri nova pitanja, A15–A18.

### Šta je usput nađeno

Proveravao sam odgovore o podacima u kodu. Četiri stvari nisu onakve kakve bi ljudi očekivali:

| # | Nalaz |
|---|---|
| A15 | Nedeljni plan šalje OpenAI-ju brojke naloga, i privatne klikove ako je X povezan. Privacy Policy to ne pominje |
| A16 | Tekst tuđe objave može da ostane u zajedničkoj kopiji (`x_posts`) bez roka, iako politika kaže da se čuva ograničeno vreme |
| A17 | Uklanjanje objave na zahtev ne nalazi mesta gde ju je neko citirao, a uklanjanje po autoru ne nalazi objave uvezene iz CSV fajla |
| A18 | Brisanje naloga ne briše zahtev za pristup beti (email), koji ostaje do 12 meseci |

Ništa od ovoga nije ispravljeno, jer je ovaj deo posla samo za dokumente. Odgovori u FAQ-u su napisani tako da su tačni za sadašnje stanje.

## Promenjeni fajlovi

- Novo: `docs/content/faq.md`, `docs/reports/day-89.md`
- Izmenjeno: `docs/owner-decisions.md`, `docs/roadmap.md`, `docs/autopilot/STATE.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, dva puta | 1289/1289, oba puta |
| `npx tsc --noEmit`, dva puta | bez grešaka |
| `npx eslint .`, dva puta | bez grešaka |
| `guard.ts build` | uspešan, pre ispravki teksta |
| `drizzle-kit check` | nije pokretan: šema nije menjana |

Posle drugog pokretanja menjani su samo dokumenti. Dužina odgovora proverena je pretragom po obrascu, ne X-ovim brojačem.

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo.

## Otvorena pitanja za vlasnika

1. **A15–A18**: preporuka je „da“ za sva četiri. A16 uradi pre deploya, A17 i A18 pre prvih testera, a A15 ide uz Day 66c.
2. **B8** (koliko Scout čeka na OpenAI) je i dalje otvoreno.
3. Pre nego što koristiš odgovor 11, pročitaj trenutna pravila X-a o automatizaciji. Odavde nisu proverena na internetu.

Za A15–A18 i B8 dovoljan je jedan red u STATE.md, pod „Owner notes“: „Prihvatam A15–A18 i B8.“

## Rizici i ograničenja

- Odgovori opisuju kod koji još nije objavljen. Do otvaranja bete prvi odgovor nekome počni sa „It isn't open yet“.
- Ne šalji ljude na `/privacy` i `/terms` dok su u njima prazne zagrade (Day 66c).
- Za ovaj tekst nema testa, jer Track E ne dozvoljava izmene koda.
- Rečenice u prvom licu su predlog. Odgovor 19 kaže šta gledaš o testerima: neka ostane tačan.
- Grana se šalje na GitHub kao rezerva. Dok ne proveriš AP1, ne zna se da li Vercel od nje pravi Preview nad produkcionom bazom.

## Sledeće

Nema više stavki koje autopilot može da radi bez tebe, pa je status **BLOCKED**. Najbrže ga pokreće prihvatanje A15–A18 i B8, a najviše otključava G1.

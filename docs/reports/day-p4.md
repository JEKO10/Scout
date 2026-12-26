# P4: Koordinacija više agenata (samo dokument)

**Status:** gotovo kao dokument; za izradu bilo čega iz njega treba tvoje odobrenje
**Commit:** cfdeb6b na grani autopilot
**Reviewer:** PASS u drugoj rundi. U prvoj je našao devet netačnih ili nepreciznih mesta u tekstu; sva su ispravljena. Dve sitne dopune posle drugog pregleda nije ponovo gledao.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Nema koda, migracije, flaga ni novih paketa.

## Šta je urađeno

Napisan je `docs/research/multi-agent.md`.

**Preporuka: ne praviti AI agente koji se međusobno dogovaraju.** Scout već ima koristan deo toga: plan, šest uloga i jedan sledeći korak, po pravilima u kodu i bez troška.

**Uticaj na trošak:**

| Način | Po pokretanju | Starter mesečno, ako se budžet za pisanje ($0.80) troši samo na to |
|---|---:|---:|
| Jedan nacrt (danas) | $0.014 | 57 |
| Nacrt i jedna ispravka | $0.028 | 28 |
| Slobodan tim agenata | oko $0.34 (pretpostavka, nije mereno) | 2 |

**Predlog umesto toga, redom, svaki korak uz posebno odobrenje:**

- **A:** dugme koje iz istraživačkog pregleda otvara pisanje nacrta na predloženu temu. Bez AI troška i bez migracije.
- **B:** beleženje koji je zadatak napravio koji AI poziv, da se zna stvarna cena zadatka. Traži migraciju.
- **C:** nacrt, besplatna provera i najviše jedna ispravka. Samo ako beta pokaže da je nacrtima to potrebno, i ako provera sa pravim modelom (G3) to potvrdi.

Dokument sadrži i pravila bezbednosti za svako prosleđivanje između koraka i uslove kada stati.

**Usput primećeno:** kad se trend obriše, stari istraživački pregled i dalje može da ga pomene u predlogu sledećeg koraka. Nije ispravljeno, jer je P4 samo dokument.

## Promenjeni fajlovi

- Novo: `docs/research/multi-agent.md`, `docs/reports/day-p4.md`
- `docs/roadmap.md`, `docs/autopilot/STATE.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test` | 1204/1204, pre pregleda i ponovo pre komita |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa.

## Otvorena pitanja za vlasnika

1. **Da li se slažeš da koordinacija ostane u kodu,** bez slobodnih AI agenata? Predlog: da.
2. **Da li napraviti A?** Predlog: da, ako testeri uopšte prave planove.
3. **Da li napraviti B pre bete,** da se cena zadataka zna od prvog testera? Traži migraciju.
4. **Da li C ostaviti** dok beta ne pokaže da je potreban? Predlog: da.

## Rizici i ograničenja

- Cena slobodnog tima je procena sa pretpostavljenim brojem koraka i tokena.
- Ostale cene su iz `docs/cost-model.md`, a cene modela ni ovog puta nisu proverene na internetu.
- Koliko traje pisanje nije mereno, pa nije sigurno da C uvek staje u 180 sekundi.
- Danas se ne čuva koliko nacrta iz Autopilota i Studija ima primedbe. Bez toga se o C ne može odlučiti; B to dodaje.

## Sledeće

Sve preostalo čeka tebe. Najviše otključavaju odgovori na pitanja iz Day 66 (G1), za 66c i 66d. P1 čeka pristup internetu.

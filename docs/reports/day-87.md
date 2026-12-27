# Day 87: Paket epizoda za video, Day 66–86

**Status:** gotovo
**Commit:** aad55b7 na grani autopilot
**Reviewer:** PASS (posle 2 runde ispravki). Prve dve ocene su bile NEEDS_WORK, sa 15 i 7 primedbi.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Kod aplikacije nije menjan i ništa nije objavljeno.

## Šta je urađeno

- **`docs/content/episodes.md`** (novo): 26 epizoda na engleskom. Svaka ima prvu rečenicu, tekst u tri dela, tekst na ekranu, šta se snima i opis za X (do 260 znakova).
- Pokriveni su Day 66–86 i P1–P4. Četiri epizode su iskrene lekcije: 22 modula pre prvog testera, kako radi autopilot, šta je autopilot uhvatio, i zašto je Lead Scout isključen.
- Na početku dokumenta piše šta mora da ostane tačno, šta proveravaš pre snimanja i **šta se ne snima**.
- **`docs/roadmap.md`**: nova stavka **Day 87b**, po tvojoj belešci od 27. 12: izmene koda iz prihvaćenih odluka A1, A5, B3 i nacrt teksta za C4. Ide pre Day 88, jer se u tim tekstovima citira naslov.

### Na šta posebno da paziš

1. **Meni naloga** gore desno može da pokaže tvoje pravo ime i email, i na demo nalogu.
2. **Imena testova** u terminalu opisuju bezbednosne ispravke koje još nisu objavljene. Snimaj samo zbir na kraju.
3. O preusmeravanju posle prijave ne govori javno dok ne primeniš AP5 i ne objaviš kod.

## Promenjeni fajlovi

- Novo: `docs/content/episodes.md`, `docs/reports/day-87.md`
- Izmenjeno: `docs/roadmap.md`, `docs/autopilot/STATE.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, dva puta | 1279/1279, oba puta |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan: šema nije menjana |

Posle drugog pokretanja testova menjani su samo dokumenti. Dužina tekstova i opisa proverena je pretragom po obrascu, ne merenjem glasa.

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo.

## Otvorena pitanja za vlasnika

Nema novih odluka. Pre snimanja potvrdi:

1. Da li je „22 modula“ tvoj broj? U repozitorijumu modul nije definisan; meni ima 18 stranica i Settings.
2. Da li je tačno da niko spolja još nije pozvan?
3. Da li je GitHub repozitorijum privatan? Izveštaji opisuju nezavršene bezbednosne ispravke, a odavde se to ne vidi.
4. Šta tačno piše u X-ovim pravilima o profilisanju (epizoda 4). Nisu proverena na internetu.

## Rizici i ograničenja

- Tekstovi nisu pročitani naglas. 30–40 sekundi važi za brži govor, oko 160 reči u minutu.
- Demo ekrani traže pripremu iz `docs/qa-session.md` (AP8), a ona još nije isprobana. Snimci terminala i dokumenata mogu odmah.
- Epizoda 16 navodi novi naslov, koji u kodu još ne postoji. To menja Day 87b.
- Tvoje rečenice u prvom licu su predlog. Promeni sve što ne bi rekao na taj način.

## Sledeće

Day 87b: prihvaćene odluke u kodu. Zatim Day 88 (objave za X) i Day 89 (pitanja i odgovori).

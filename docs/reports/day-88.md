# Day 88: Objave za X i najava bete

**Status:** gotovo
**Commit:** 3f673db na grani autopilot
**Reviewer:** PASS (u prvoj rundi, sa pet manjih primedbi). Svih pet je ispravljeno; te ispravke reviewer nije ponovo gledao.

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u. Kod aplikacije nije menjan i ništa nije objavljeno na X-u.

## Šta je urađeno

- **`docs/content/x-posts.md`** (novo), na engleskom:
  - **20 samostalnih objava.** Ispod svake piše na čemu počiva: ekran, fajl u kodu i prekidač. Nijedna ne govori o nečemu što je testerima isključeno.
  - **Najava bete, 8 objava**, sa `[SIGNUP LINK]`. Ispred nje je lista šta mora da bude tačno pre objavljivanja.
  - **Odgovori ljudima koji hoće da uđu:** dva javna i dve poruke.
  - Tabela: šta da proveriš ili preskočiš ako promeniš neki prekidač.

### Na šta posebno da paziš

1. **Najavu ne objavljuj pre deploya**, pravnih stranica i prvih testera. Uslovi su na početku tog dela.
2. **Objave 2, 11, 17 i 18** kažu „Not launched yet“. Izbaci to kad se beta otvori. Do tada stavi istu rečenicu i u profil ili zakačenu objavu.
3. **Sedma objava najave** kaže da još nema koga da citiraš. Izbaci je čim to prestane da bude tačno.
4. **Objave 12 i 13** važe samo ako uključiš `CONTENT_QUALITY_GATE_ENABLED`.

## Promenjeni fajlovi

- Novo: `docs/content/x-posts.md`, `docs/reports/day-88.md`
- Izmenjeno: `docs/roadmap.md`, `docs/autopilot/STATE.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, dva puta | 1289/1289, oba puta |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan, pre ispravki teksta |
| `drizzle-kit check` | nije pokretan: šema nije menjana |

Dužina objava (do 280 znakova) proverena je pretragom po obrascu, ne X-ovim brojačem.

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa novo.

## Otvorena pitanja za vlasnika

Nema novih odluka. Najava bete čeka G1, G2, G4 i probu prve prijave testera (BP4).

## Rizici i ograničenja

- Objave opisuju kod koji još nije objavljen i kvalitet koji nije proveren sa pravim modelom (G3). Zato nigde ne piše da Scout dobro radi, samo šta radi.
- Rečenice u prvom licu su predlog. Promeni sve što ne bi rekao na taj način.
- Za ove tekstove nema testa, jer Track E ne dozvoljava izmene koda. Ako se promene plan Starter ili tekst na ekranu, proveri objave ručno.
- Grana se šalje na GitHub kao rezerva. Dok ne proveriš AP1, ne zna se da li Vercel od nje pravi Preview nad produkcionom bazom.

## Sledeće

Day 89: pitanja i odgovori (`docs/content/faq.md`). To je poslednja stavka koja ne čeka tebe.

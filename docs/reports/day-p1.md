# P1: Instagram, istraživanje izvodljivosti (samo dokument)

**Status:** delimično. Dokument je napisan, ali podaci o Meti nisu provereni na internetu.
**Commit:** 80d3d2a na grani autopilot
**Reviewer:** PASS u prvoj rundi, kao delimično urađeno. Primedbe na dokument su sređene posle pregleda i reviewer ih nije ponovo gledao. Ni on nije imao pristup internetu.

Nije pravljena Meta aplikacija, nema koda koji zove Metu, i kod Scouta nije menjan.

## Šta je urađeno

Napisan je `docs/research/instagram.md`: dozvole, App Review, šta se vidi na svom a šta na tuđim nalozima, limiti, trošak i preporuka.

**Preporuka: ne praviti Scout za Instagram sada.**

1. Aplikacija ne može da komentariše tuđe objave. Korisnik bi morao sam da kopira tekst, otvori objavu i nalepi ga.
2. Scout bi video manje: objave profesionalnih naloga koje korisnik navede, ali ne i komentare ispod njih, lične naloge ni pretragu po ključnim rečima.
3. Pre prvog spoljnog korisnika moraju da prođu App Review i provera firme, a podaci o firmi još čekaju G1.

**Umesto toga:** izmeriti interesovanje, pa prvo probati opise za Instagram u Content Studiju (može uz P2). Za to ne treba pristup Meti.

## Zašto je delimično

Pretraga interneta i čitanje stranica nisu dozvoljeni u autopilot sesiji: `WebSearch` i `WebFetch` su odbijeni. Zato sve o Meti potiče iz ranijeg znanja modela. U dokumentu to piše na vrhu, tvrdnje o Meti nose procenu pouzdanosti, a odeljak 9 navodi šta treba proveriti i gde.

## Promenjeni fajlovi

- Novo: `docs/research/instagram.md`, `docs/reports/day-p1.md`
- Stanje: `docs/roadmap.md`, `docs/autopilot/STATE.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `guard.ts preflight` | prošao |
| `npm test` | 1177/1177, dva puta |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | nije pokretan, kod nije menjan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |

## Čeka produkciju (migracije, env promenljive, flagovi)

Ništa.

## Otvorena pitanja za vlasnika

1. **Kako da se provere podaci o Meti?** Predlog: dozvoli `WebSearch` i `WebFetch(domain:developers.facebook.com)` u `.claude/settings.json` (autopilot ne sme da menja taj fajl), pa će jedan ciklus proveriti odeljak 9. Možeš i sam da otvoriš prve dve stavke; samo one mogu da promene preporuku.
2. **Da li se slažeš da se Instagram sada ne pravi?** Ako se slažeš, provera nije hitna.

## Rizici i ograničenja

- Nazivi dozvola i brojke za limite mogu biti zastareli.
- Najvažnije nepoznato: da li Metini uslovi dozvoljavaju da se tuđe objave šalju AI provajderu.
- Trajanje App Review-a nije procenjeno, jer za to nema pouzdanog osnova.

## Sledeće

P2: prototip za Content Repurposing, iza isključenog flaga.

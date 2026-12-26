# Paket za beta testere

Napisano na Day 84. Tekstovi za testere su na engleskom, spremni za kopiranje. Ovo uputstvo je samo za tebe.

| Fajl | Šta je | Kad ga šalješ |
|---|---|---|
| `invitation.md` | Pozivnica, za X DM i za email | Kad je nalog napravljen i pozivnica upisana |
| `guide.md` | Prvih 10 minuta u Scoutu | Uz pozivnicu |
| `known-limitations.md` | Šta u beti ne radi i zašto | Uz pozivnicu |
| `check-ins.md` | Poruke za dan 1, 3 i 7 | Tih dana, ručno |
| `feedback-form.md` | Sedam pitanja | Dan 7 |

Ništa se odavde ne šalje samo. Poruke šalješ ti.

## Pre prve pozivnice

1. G2 (deploy) i G4 (testeri) su štiklirani, a provera uživo tvojim nalogom je prošla (BP2 u `docs/owner-decisions.md`).
2. Prekidači su kao u `docs/flags.md`, odeljci 1–3. Tekstovi opisuju baš to stanje. Ako neki od njih ne uključiš, vidi tabelu ispod.
3. Proveren je prvi ulazak testera (BP4). Prema runbooku nalog praviš ti, ali nigde ne piše kako tester dobija lozinku. Pozivnica zato kaže da je sam postavi preko „Forgot your password?“. Taj put postoji na stranici za prijavu, ali **nije isproban**. Lozinku ne šalji u poruci.
4. Zameni sve u uglastim zagradama:

| Oznaka | Šta upisuješ |
|---|---|
| `[NAME]`, `[YOUR NAME]` | Ime testera i tvoje |
| `[WHY YOU]` | Jedna istinita rečenica zašto baš ta osoba |
| `[SCOUT URL]` | Adresa Scouta |
| `[EMAIL]` | Adresa na koju glasi pozivnica |
| `[END DATE]` | Dan isteka pozivnice, ispiše ga `beta-grants.ts invite` |
| `[CONTACT]` | Gde da ti pišu. Stranica Contact nema nijedan kanal dok ne rešiš A8 |

Imena, emailove i odgovore testera ne upisuj u repozitorijum.

## Ako promeniš prekidač, promeni i tekst

| Prekidač | Gde se pominje |
|---|---|
| `FIRST_RUN_GUIDE_ENABLED` | `guide.md`: lista „Getting started“ |
| `CONTENT_QUALITY_GATE_ENABLED` | `known-limitations.md`: granica od 280 znakova na Home |
| `INBOX_SPEED_ENABLED` | `guide.md`: „Open reply on X“ i prečice. Bez njega dugme je „Reply on X“ |
| `WEEKLY_REVIEW_ENABLED` | `guide.md` i `check-ins.md`: „Weekly review“ |
| `SCOUT_TEST_MODE` | `known-limitations.md`: kratka skeniranja, jedno po jedno automatsko, bez odgovora |
| `X_OAUTH_ENABLED` | `guide.md`, korak 1: opisana su oba slučaja |
| `X_COMPLIANCE_JOBS_ENABLED` | `known-limitations.md`: obrisane objave |

`tests/day84.test.ts` pada ako dugme iz vodiča više ne postoji u kodu, ako se promene limiti plana Starter ili ako pozivnica pomene nešto što je isključeno.

## Kako pratiš testere

`/dev/runs`, deo „Private beta“ (samo interni nalog): ko je gde stao, potrošnja i povratak na dan 1, 3 i 7. Testeri su tamo prikazani samo kao početak ID-ja, bez imena. `check-ins.md` ima poruke za najčešća mesta na kojima neko stane.

Poruke sa dugmeta „Feedback“ čitaš na istoj strani, uz početak ID-ja naloga. Duži odgovori iz `feedback-form.md` stižu tebi, u poruci.

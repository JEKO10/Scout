# Day 90: Rupe u brisanju podataka (A16–A18)

**Status:** gotovo
**Commit:** ff1050a na grani autopilot
**Reviewer:** PASS (u prvoj rundi), uz 6 manjih primedbi. Pet je rešeno posle pregleda, i te izmene reviewer nije ponovo gledao. Jedna čeka tebe (CRM strana, dole).

Produkcija nije dirana. Nije bilo pravih poziva ka OpenAI-ju ni X-u.

## Šta je urađeno

**A16: zajednička kopija tuđe objave.** Briše se najkasnije 30 dana od objavljivanja, i kad na nju pokazuje prilika i kad čeka ocenjivanje. Unutar 30 dana oba izuzetka važe kao pre.

**A17: citati i CSV uvoz.** Prvo je provereno, kako si tražio, može li se citirana objava pouzdano naći u onome što čuvamo. **Nije mogla:**

- Koja je objava citirana pisalo je samo u zajedničkoj kopiji, a ona obično nestaje posle 14 dana. Tekst kod korisnika ostaje 30 dana, a kod kupaca 90.
- Zato je dodata jedna kolona u `scout_candidates`, sa ID-jevima objava na koje se objava odnosi (**migracija 57**). Preko nje se nalaze i prilika i kupac od iste objave.

Kad se objava ukloni po ID-u:

- njen tekst nestaje i iz tuđih citata, kod svih korisnika
- reči onoga ko je citirao ostaju
- briše se i AI tekst o tom citatu, jer je pisan na osnovu obe objave

Uklanjanje po autoru sada nalazi i objave iz CSV fajla, i ono što je skeniranje od njih napravilo, preko X imena koja Scout zna za taj nalog. Provera sa X-om (kad se uključi) pita i za citirane objave.

**A18: zahtev za betu.** Brisanje naloga briše i zahtev poslat sa adrese iz pozivnice ili sa adrese prijave. Adresa prijave se koristi samo ako je potvrđena, da niko ne bi mogao da obriše tuđ zahtev.

**A15** je zapisan uz Day 66c. Pravni tekst nije menjan. **B8** je posebna stavka, Day 91.

## Promenjeni fajlovi

- Baza: `db/schema.ts`, `db/queries/` (`compliance`, `cleanup`, `accountDeletions`, `betaRequests`, `scoutCandidates`), migracija `20261227222248_quoted_post_ids` i njen rollback
- Servisi: `services/account/deleteAccount.ts`, `services/compliance/xCompliance.ts`, `services/scheduler/cleanup.ts`, `actions/account.ts`
- Ostalo: `lib/posts/quotedPost.ts`, `lib/leads/intent.ts`, komentar u `scripts/ops/remove-x-content.ts`
- Testovi: `tests/day90.test.ts` (novo, 10 testova), `tests/scheduler.test.ts` (novi parametar, iste provere)
- Dokumenti: `docs/content/faq.md` (odgovori 15, 20 i 22), `docs/release-runbook.md`, `docs/merge-plan.md`, `docs/owner-decisions.md`, `docs/roadmap.md`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `npm test`, pre pregleda i pre commita | 1299/1299, oba puta |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan, na konačnom kodu |
| `drizzle-kit check` | u redu |
| `migrate-test` i `rollback-check` | u redu: 57 → 56 → 57, šema ista |

## Čeka produkciju (migracije, env promenljive, flagovi)

- **Migracija 57** (`20261227222248_quoted_post_ids`): jedna kolona sa podrazumevanom vrednošću. Mora **pre** koda, jer je novi kod čita pri svakom skeniranju. Stari kod radi i sa njom.
- Novih env promenljivih i prekidača nema.
- Prvo čišćenje posle deploya obrisaće i zajedničke kopije starije od 30 dana, do 1.000 po prolazu. To je namerno.

## Otvorena pitanja za vlasnika

1. **A19 (novo):** istorija kupca u CRM-u čuva nekoliko reči iz njegovih kasnijih objava, a predlog sledećeg koraka ostaje i kad se objava ukloni. Ni jedno ni drugo se ne briše. Preporuka: obrisati, pre uključivanja Lead Scouta.
2. **CRM strana (`app/crm/[id]/page.tsx`):** kad je tekst uklonjen, prikazuje prazne navodnike. Guard ne može da sačuva fajl sa zagradama u putanji, pa je to za tebe: prikaži `lead.reason` i `lead.evidence` samo kad nisu prazni. Lead Scout je isključen, pa nije hitno.

## Rizici i ograničenja

- **Citati upisani pre ove verzije** nalaze se samo dok postoji zajednička kopija, obično 14 dana.
- **Uklanjanje po autoru** nalazi citate samo onih njegovih objava koje je Scout pročitao. Ko je autor citirane objave, Scout ne čuva. Zato od onoga ko traži uklanjanje uzmi i linkove do objava; to piše i u odgovoru 22.
- **CSV objave naloga koji Scout ne zna sa X-a** ne nalaze se po autoru, samo po ID-u objave.
- **Staro X ime** možda sada pripada nekom drugom. Tada se obrišu i njegove uvezene objave, koje korisnik može ponovo da uveze.
- **Zahtev za betu sa druge adrese**, ili od nekog ko nikad nije imao nalog, ostaje do 12 meseci.
- Privacy Policy još opisuje staro stanje za zajedničku kopiju i zahteve za betu. Izmena je zapisana uz Day 66c.
- Brisanje naloga nije isprobano sa pravim Neon Auth-om (Day 66d).

## Sledeće

Day 91 (B8): kraće čekanje na OpenAI, 80 sekundi po pokušaju, a duže za Brain. Prihvaćeno je i ne čeka nijedan gate.

# Day 66b2: Obračun OpenAI rezervacija (bezbedna verzija)

**Status:** gotovo
**Commit:** `05d0f29` na grani autopilot
**Reviewer:** PASS (posle 0 rundi popravki; jedna P3 primedba ipak ispravljena pre commita)

## Šta je urađeno

Pre slanja svakog OpenAI zahteva, njegov najgori mogući trošak se rezerviše (Day 47.1). Pravilo je sada eksplicitno u kodu: rezervacija se oslobađa, ili zamenjuje stvarnim troškom, **samo kad je sigurno šta je OpenAI naplatio**. U svim ostalim slučajevima ostaje cela.

Novi modul `lib/ai/outcome.ts` svrstava ishod svakog zahteva u jednu od četiri vrste (`OpenAIOutcome`). Iz vrste sledi šta se radi sa rezervacijom (`settlementUsd`):

| Ishod | Kada | Rezervacija |
|---|---|---|
| `not_sent` | zahtev je otkazan pre slanja; ime servera nije pronađeno (`ENOTFOUND`, `EAI_AGAIN`); veza je odbijena (`ECONNREFUSED`); veza nije uspostavljena na vreme (`UND_ERR_CONNECT_TIMEOUT`). Kad se proba više adresa, važi samo ako nijedna nije uspela da se poveže. | oslobađa se (0) |
| `rejected` | OpenAI je odbio zahtev pre ikakvog rada: 400, 401, 403, 404, 413, 415, 422, 429. Statusi se proveravaju prema listi dozvoljenih. | oslobađa se (0) |
| `completed` | 2xx odgovor sa brojem tokena, za model koji ima cenu | zamenjuje se stvarnim troškom |
| `uncertain` | sve ostalo: istek vremena, otkazivanje dok je zahtev u toku, prekinuta veza (`ECONNRESET` i slično), mrežna greška bez poznatog uzroka, 5xx, 408, 409, 402, 410 i ostali statusi van liste, 400 sa `invalid_prompt` (prompt koji je OpenAI označio bezbednosnom proverom), 2xx bez broja tokena, nečitljiv odgovor ili model bez cene | **ostaje cela** |

`guardedFetch` u `lib/ai/client.ts` sada samo primenjuje taj ishod. Ponašanje se razlikuje od ranijeg u ovome:

- **Novo oslobađanje:** greške pri povezivanju i otkazivanje pre slanja. Ranije su se zadržavale iako zahtev nikad nije stigao do OpenAI-ja.
- **Strože zadržavanje:** 4xx se ranije oslobađao za sve statuse osim 408 i 409. Sada se oslobađa samo za statuse sa liste. 402, 410, ostali nepoznati 4xx i 400 `invalid_prompt` ostaju rezervisani.
- Ostalo je isto: 5xx, 408, 409, istek vremena i odgovor bez broja tokena zadržavaju rezervaciju, kao i ranije.

`guardedFetch` je izvezen samo zbog testa koji proverava otkazivanje pre slanja. Aplikacija i dalje ide samo kroz `getOpenAI`.

## Promenjeni fajlovi

- `lib/ai/outcome.ts` (novo): vrste ishoda i pravila
- `lib/ai/client.ts`: `guardedFetch` koristi ta pravila; dodato oslobađanje kod otkazivanja pre slanja
- `tests/day66b2.test.ts` (novo, 15 testova): pravila sama za sebe, i ceo put kroz pravi OpenAI klijent do mesečnog limita korisnika u `scout_test`. Pokriveni su: obračun stvarnog troška; odgovor bez broja tokena; 400, 401 i 429; 400 `invalid_prompt`; 500, 503, 408, 409 i 402; odbijena veza, ime koje nije pronađeno i veza koja nije uspostavljena na vreme; prekinuta veza; istek vremena u SDK-u; otkazivanje pozivaoca dok je zahtev u toku; otkazivanje pre slanja.

Postojeći testovi nisu menjani.

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

Sve je pokrenuto u ovom ciklusu, na lokalnoj `scout_test` bazi, posle poslednje izmene:

| Provera | Rezultat |
|---|---|
| `npm test` (ceo paket) | 949/949 |
| `tests/day66b2.test.ts` | 15/15 |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check`, migracije | nije potrebno: šema nije menjana |

Nije bilo pravih OpenAI poziva; OpenAI je zamenjen lažnim odgovorima na nivou `fetch`.

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija, env promenljivih ni flagova. Izmena važi čim se kod objavi.

## Koliko neizvesni ishodi mogu da potroše od testerovih $4

**Merenih podataka nema.** Ne znam koliko često Scout u praksi dobija 5xx, istek vremena ili prekinutu vezu, jer to nije mereno. Ispod su samo granice izračunate iz koda, uz jasno označene pretpostavke.

Rezervacija po pokušaju = bajtovi prompta × $5/1M + `max_output_tokens` × $30/1M (gpt-5.5, `lib/ai/ceiling.ts`, `lib/ai/limits.ts`). Izlazni deo je poznat. Ulazni deo zavisi od veličine prompta, koja nije merena: svakih 10 KB prompta dodaje $0.05.

| Operacija | `max_output_tokens` | Izlazni deo | Primer sa pretpostavljenim promptom | Neizvesnih pokušaja do $4 |
|---|---|---|---|---|
| Odgovor (reply) | 4,000 | $0.12 | 10 KB → $0.17 | ≈ 23 |
| Ocenjivanje (10 objava) | 8,000 | $0.24 | 20 KB → $0.34 | ≈ 11 |
| Brain iz objava | 10,000 | $0.30 | 30 KB → $0.45 | ≈ 8 |
| Brain iz onboardinga | 6,000 | $0.18 | 5 KB → $0.205 | ≈ 19 |

SDK podrazumevano ponavlja neuspeo zahtev dva puta (`maxRetries` 2, nije menjano u `lib/ai/client.ts`). Ponavlja kod 408, 409, 429, 5xx, grešaka u vezi i isteka vremena, a svaki pokušaj ima svoju rezervaciju. Jedno generisanje odgovora koje padne u sva tri pokušaja zato zadrži do ≈ $0.51 (uz gornju pretpostavku), a jedno ocenjivanje do ≈ $1.02. Automatski tokovi (automatska priprema u Inboxu, automatski Studio) već idu sa `maxRetries: 0`. 429 se od sada oslobađa, pa ponavljanja posle ograničenja brzine ne troše limit.

Praktično: ako OpenAI ima ispad dok tester radi, oko **4 ocenjivanja ili 7–8 odgovora koji padnu u sva tri pokušaja** mogu da potroše ceo mesečni limit od $4. U normalnom radu, bez ispada, neizvesnih ishoda bi trebalo da bude malo, ali to nije izmereno.

## Predlozi za ublažavanje (nisu primenjeni)

1. **Manje ponavljanja za korisničke pozive:** `maxRetries: 1` umesto 2 smanjuje najgori slučaj po neuspelom pozivu sa 3× na 2× rezervacije. Cena: korisnik češće vidi grešku pri kratkim ispadima.
2. **Evidencija neizvesnih rezervacija:** brojač i iznos neizvesnih ishoda po korisniku i mesecu (nova kolona ili tabela, zahteva migraciju), prikazan u internom pregledu bete. Vlasnik bi tako video kad je testeru limit pojeo ispad, a ne stvarna upotreba.
3. **Ručno usklađivanje:** vlasnik povremeno uporedi dnevni zbir Scouta sa OpenAI računom (dashboard ili Costs API, za koji treba admin ključ, pa G3). Razliku testeru vraća privremenim povećanjem limita (`beta_grants` / `usageLimitOverrides`).
4. **Upozorenje i na istek vremena u SDK-u:** sada se `openai_unavailable` ne šalje kad zahtev prekine SDK-ov tajmer, jer se to ne razlikuje od otkazivanja pozivaoca. Mala izmena bi razlikovala ta dva slučaja.
5. **Ne preporučujem** automatsko oslobađanje neizvesnih rezervacija posle nekog vremena: to bi ukinulo garanciju da potrošnja nikad ne prelazi limit.

## Otvorena pitanja za vlasnika

1. Da li da se primeni neki od predloga 1–4? Predlog 2 zahteva migraciju, a predlog 3 zahteva G3.
2. Ostaje pitanje iz Day 66b1: guard ne prihvata putanje sa `[` ili `]` (dinamičke Next.js rute).

## Rizici i ograničenja

- **Pretpostavka:** 400, 401, 403, 404, 413, 415, 422 i 429 znače da OpenAI nije ništa naplatio. To je uobičajeno ponašanje OpenAI-ja, ali u kodu ne može da se dokaže. Izuzetak koji je reviewer naveo (400 `invalid_prompt`) sada zadržava rezervaciju.
- Stvarni trošak se računa po imenu modela iz odgovora OpenAI-ja, ne po imenu iz zahteva. To je ispravno za imena snimaka modela (npr. `gpt-5.5-2026-04-23`). Kad bi odgovor naveo jeftiniji model sa cenom, obračun bi bio niži od stvarnog. Rizik je mali.
- Otkazivanje do kog dođe tokom same rezervacije testirano je direktno na `guardedFetch`. Kroz SDK to ne može pouzdano da se izazove.
- Greške pri povezivanju zavise od kodova koje vraća Node `fetch` (undici). Ako se kod promeni u novijoj verziji, ishod postaje neizvestan, što je bezbedna strana.
- Isto pravilo nije primenjeno na X klijent (`lib/x/client.ts`); stavka se odnosi samo na OpenAI.

## Sledeće

Day 66b3: lokalno automatsko čuvanje nacrta i teksta tokom izmene (nacrti nikad u analitici ni logovima), i provera preloma dugih reči na Home karticama (ili napomena da to vlasnik treba da proveri u pregledaču).

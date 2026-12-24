# Day 66b3: Lokalno čuvanje nacrta, nacrti van logova, prelom dugih reči na Home

**Status:** gotovo
**Commit:** b0ae962 na grani autopilot
**Reviewer:** PASS (posle 1 runde)

Produkcija nije dirana. Nije bilo pravih OpenAI ni X poziva. Nema migracije ni novih paketa.

## Šta je urađeno

**1. Lokalno čuvanje teksta tokom izmene.** Day 66 je naveo rizik da se nesačuvan tekst gubi ako sesija istekne usred pisanja. Sada se tekst koji se menja čuva u `localStorage` tog pregledača, dok ga server ne sačuva:
- Content Studio nacrt (naslov i postovi), izmena u Approval Inbox-u i oba nacrta odgovora na Opportunity kartici.
- Uz svaku kopiju se čuva i tekst koji je server tada imao. Kopija se nudi samo ako server i dalje ima baš taj tekst. Ako je tekst u međuvremenu sačuvan iz drugog taba ili sa drugog uređaja, kopija se briše i ne gazi noviji rad.
- Kad se editor otvori a postoji nesačuvana kopija, prikazuje se poruka sa dugmićima „Restore them“ i „Discard“. Tekst se nikad ne vraća sam.
- Kopija se briše čim je tekst sačuvan, posle 7 dana, ili kad se na istom pregledaču prijavi drugi profil (`LocalBackupOwner` u headeru). Najveća veličina je 20.000 znakova. Ako pregledač ne dozvoljava `localStorage` (privatni režim, pun prostor), editor radi kao pre.
- Kopija se upisuje odmah pri svakoj promeni, pa se ništa ne gubi kad se editor zatvori ili tab nestane.
- Kopija nikad ne napušta pregledač: nema mrežnog poziva, analitike, logovanja ni server akcije (test to proverava u izvornom kodu).

**2. Nacrti van logova.** Utvrđeno je da `DrizzleQueryError` u poruci nosi sve parametre neuspelog upita (`Failed query: … params: …`). Kod neuspelog čuvanja nacrta to znači da tekst nacrta završi u server logu. Test na lokalnoj `scout_test` bazi to dokazuje pravim upitom. Novi `lib/logging/safeError.ts` (`safeErrorMessage`) loguje samo SQL i šifru greške i imena (constraint, tabela, kolona). Ne loguje vrednosti, a ne loguje ni poruku same baze, jer Postgres u njoj ponekad citira vrednost.
- Primenjeno u: `actions/content.ts`, `actions/inbox.ts`, `actions/replies.ts`, `actions/replyIntents.ts`, `actions/publishing.ts`, `services/inbox/inbox.ts`, `services/autopilot/tasks.ts`, `services/automations/engine.ts`, `services/scheduler/tick.ts`.
- Čuvanja nacrta koja ranije nisu hvatala grešku (`saveDraftAction`, `inboxSaveTextAction`, `editReplyAction`, `recordReplyIntentAction`) sada je hvataju, pa Next.js ne loguje celu poruku. Korisnik dobija kratku poruku, a tekst ostaje u lokalnoj kopiji.
- **Analitika:** sva mesta gde se zove `track()` su pregledana i nijedno ne šalje tekst korisnika. `inbox_revision.edit` je fiksni ključ brze izmene. Kod analitike nije menjan.

**3. Prelom dugih reči na Home.** `.inbox-card` je već imao `overflow-wrap: anywhere`. Daily briefing (`.brief-why`, `.brief-source`, `.brief-chips`, `.brief-lede`) ga nije imao, a `.brief-source` prikazuje X handle-ove i delove postova. Dodati su `.brief` i nova poruka `.restore-backup` u Day 66 pravilo. Na telefonu (≤640px) kartice imaju jednu kolonu `minmax(0, 1fr)`. **Nije pogledano u pregledaču** (autopilot nema dev server): proveru na 375px treba da uradi vlasnik.

**Ispravke iz review-a (runda 1):** AI izmena jednog posta u Studiju je mogla da pregazi tekst kucan dok je zahtev trajao (vraćen funkcionalni `setPosts`). Logovanje je dodato na još tri pozadinske putanje. Kopija se čuva i dok je poruka „Restore“ otvorena. Upis više ne čeka 400 ms. Odgovori se upoređuju u normalizovanom obliku, pa netaknut nacrt ne izgleda izmenjen.

## Promenjeni fajlovi

- Novo: `lib/drafts/localBackup.ts`, `lib/logging/safeError.ts`, `components/drafts/useLocalBackup.ts`, `components/drafts/RestoreBackupNotice.tsx`, `components/drafts/LocalBackupOwner.tsx`, `tests/day66b3.test.ts`
- Izmenjeno: `components/content/DraftEditor.tsx`, `components/inbox/InboxEditor.tsx`, `components/opportunities/ReplyDrafts.tsx`, `components/AppHeader.tsx`, `app/globals.css`, `actions/content.ts`, `actions/inbox.ts`, `actions/replies.ts`, `actions/replyIntents.ts`, `actions/publishing.ts`, `services/inbox/inbox.ts`, `services/autopilot/tasks.ts`, `services/automations/engine.ts`, `services/scheduler/tick.ts`

## Provere (testovi, tsc, eslint, build, drizzle-kit check)

| Provera | Rezultat |
|---|---|
| `tests/day66b3.test.ts` | 16/16 |
| `npm test` (lokalni `scout_test`) | 965/965, posle ispravki iz review-a |
| `npx tsc --noEmit` | bez grešaka |
| `npx eslint .` | bez grešaka |
| `guard.ts build` | uspešan |
| `drizzle-kit check` | nije pokretan, šema nije menjana |
| QA u pregledaču | nije rađen, čeka vlasnika |

## Čeka produkciju (migracije, env promenljive, flagovi)

- Nema migracija ni env promenljivih.
- Nema flaga: ovo je ispravka blokera za betu, ne nova mogućnost.

## Otvorena pitanja za vlasnika

1. **Odjava i deljeni računari:** posle odjave nesačuvan tekst ostaje u `localStorage` tog pregledača do 7 dana, ili dok se ne prijavi drugi profil. Odjava ide kroz Neon Auth `UserButton`, koji nema mesto za kačenje. Brisanje pri odjavi zahteva izmenu auth rute sa uglastim zagradama, a guard takvu putanju ne može da commit-uje (pitanje iz Day 66b1). Da li je ovo prihvatljivo za betu, ili treba kraći rok čuvanja?
2. **Provera u pregledaču na 375px:** Home (inbox kartice i daily briefing) sa dugačkom reči ili linkom bez razmaka. Takođe treba proveriti poruku „You have unsaved changes…“: izmeniti nacrt, sprečiti čuvanje (npr. isključiti mrežu), osvežiti stranicu i kliknuti Restore.

## Rizici i ograničenja

- Testovi hook-a i editora proveravaju izvorni kod, nisu testovi ponašanja (projekat nema React test okruženje). Čista logika (`localBackup.ts`, `safeError.ts`) ima testove ponašanja.
- Ako je poruka „Restore“ otvorena, a korisnik izmeni tekst pa ga vrati na sačuvani, u kopiji ostaje međuverzija. Na sledećoj poseti biće ponuđena. Ništa se ne gubi, ali može da zbuni.
- Kad se prijavi drugi profil, brisanje se radi iz headera. Postoji kratak trenutak u kom može da obriše kopiju koju je novi profil upravo napisao. Tekst je tada i dalje u editoru.
- Ostala logovanja celih grešaka (brain, onboarding, watchlist, runScout) ne rade sa tekstom nacrta i nisu menjana.

## Sledeće

Day 66b je završen. Day 66c i 66d čekaju G1. Sledeća stavka bez gate-a je Day 67: Billing readiness in sandbox.

# Nacrt: Uslovi i Privacy Policy kad se registracija otvori

Napisano na Day 87b (27. 12. 2026), po prihvaćenoj odluci C4. **Ovo je samo nacrt teksta.** Stranice `/terms` i `/privacy` nisu menjane, a pravnik ovo nije pregledao.

**Kada se unosi:** u istom deployu u kom `NEXT_PUBLIC_REGISTRATION_OPEN` postaje `true` (gate G7, `docs/launch-checklist.md`, odeljak 4). Ne ranije: dok je registracija zatvorena, sadašnji tekst je tačan, a ovaj nije.

**Uz to:** promeni datum na vrhu obe stranice i javi postojećim korisnicima. Uslovi (odeljak 12) i Privacy Policy („Changes“) obećavaju obaveštenje o bitnim izmenama.

Praznine u uglastim zagradama (A8–A11) i izmene A12–A14 nisu ovde: to je Day 66c.

## 1. Terms, odeljak 3 „Your account“, prvi pasus

**Sada:**

> During the private beta you need an invitation, which works only for the verified email address it was sent to. An invitation can include the Starter plan free of charge until a date shown in Settings. It isn't a subscription: nothing is charged and nothing renews. When it ends, or if we end it earlier, Scout stops working for your account; your data stays until you delete it, and you can still do that.

**Predlog, dva pasusa:**

> Anyone can create an account with an email address they confirm. New accounts start on the Free plan, which has no end date and needs no card.
>
> If we invited you to the private beta, your invitation works only for the email address it was sent to, and can include the Starter plan free of charge until a date shown in Settings. It isn't a subscription: nothing is charged and nothing renews. When it ends, you can continue on the Free plan with the same account and data. We may end your access if you break these terms. Scout then stops working for your account; your data stays until you delete it, and you can still do that.

Spisak ispod tog pasusa ostaje isti.

**Pre objavljivanja proveri „When it ends, you can continue on the Free plan“.** Kod to sada ispunjava samo ako se osoba vrati u roku od 90 dana od isteka pozivnice. Posle toga se zapis o pozivnici briše, pa Scout vidi nalog bez pristupa i ne pušta ga samog (`selfServeStep` u `lib/beta/access.ts`). Izbor: ispraviti kod pre lansiranja (preporuka), ili dodati „if you come back within 90 days“.

**Odluči:** rečenica „We may end your access if you break these terms“ je uža od sadašnje, koja razlog ne navodi. Odeljak 10 već dozvoljava gašenje uz obaveštenje. Pitaj pravnika koja ti odgovara.

## 2. Terms, odeljak 8 „Plans, billing and usage limits“, prva rečenica

**Sada:**

> Paid plans aren't on sale during the private beta.

**Predlog, ako se lansira bez naplate:**

> Paid plans aren't on sale yet.

Ako je tada uključen Paddle Live (G5), rečenica se briše, a „Paid plans, when available, are billed…“ postaje „Paid plans are billed…“.

## 3. Privacy Policy, „What we collect“

### „Beta access requests“

**Sada:** počinje sa „if you request access on our home page, your email address and, if you give them, …“ i opisuje formu koja se posle otvaranja više ne prikazuje.

**Predlog za prve tri rečenice:**

> **Beta access requests:** if you asked for access before registration opened, the email address and, if you gave them, the X handle and the note about what you'd use Scout for. We used them only to review your request and to email you about access. A request didn't create an account and isn't used for marketing; it is handled only by the providers that run Scout (Neon and Vercel, see "Who we share it with").

Poslednja rečenica, o brojačima zahteva, mora da ostane u nekom obliku: isti brojači čuvaju i javne stranice, a deo „Usage and product analytics“ se poziva na njih. Predlog:

> To stop abuse of our public pages, Scout counts requests per network using keyed hashes (never the IP address itself); those counters are deleted after two days.

Ako se registracija kasnije opet zatvori, forma se vraća, pa treba vratiti i stari tekst.

### „Beta invitations“

**Sada:**

> Scout is invitation-only during the beta. For each invitation we keep the invited email address, the account that accepted it, when it starts and ends, and, if access was ended, when and why. An invitation can include the Starter plan for a limited time, free of charge and without a subscription.

**Predlog, sa novim nazivom stavke:**

> **Access to Scout:** when you first open Scout with a confirmed email address, we record that address, your account and the date, so we know who may use Scout. If you were invited, we also keep who invited you, when the invitation ends and any note we made about it. If access was ended, we keep when and why. An invitation can include the Starter plan for a limited time, free of charge and without a subscription.

„Who invited you“ i „any note“ su novi u tekstu, ali nisu novi podaci: tabela `beta_grants` ih već ima (`grantedBy`, `note`), a sadašnja stranica ih ne pominje. Ako u beleške ne upisuješ ništa o ljudima, taj deo može da se izostavi.

## 4. Privacy Policy, „Retention and deletion“

**Sada:**

> Beta invitations: 90 days after they ended.

**Predlog:**

> Records of who may use Scout: while your account exists. Invitations and access that ended: 90 days after the end, or longer while a subscription still depends on them.

„Beta access requests: 12 months after they were sent“ ostaje.

**Sada, u pasusu „Everything else…“:**

> If your access to the beta ends, nothing runs for your account any more, but your data stays until you delete the account, which you can still do.

**Predlog:**

> If your access to Scout ends, nothing runs for your account any more, but your data stays until you delete the account, which you can still do.

## 5. Ne menja se

- **Refund Policy**, „Free plan and beta invitations“: tačno je i posle otvaranja.
- **Contact, `/no-access`, početna, `/pricing`, prijava**: same menjaju tekst prema `NEXT_PUBLIC_REGISTRATION_OPEN` (Day 77).
- „Scout is in beta“ i „during the beta“ u Uslovima i Privacy Policy: posle otvaranja Scout je i dalje beta, samo otvorena.

## 6. Odakle su tvrdnje

| Tvrdnja | Kod |
|---|---|
| Ulaz samo sa potvrđenim emailom, plan Free bez roka | `selfServeStep` u `lib/beta/access.ts`, `insertSelfServeGrant` u `db/queries/betaGrants.ts` |
| Posle isteka pozivnice nastavlja se na Free, ali samo u roku od 90 dana (vidi odeljak 1) | `renewAsSelfServe`, isti fajl |
| Šta se čuva o pristupu | tabela `beta_grants` u `db/schema.ts` |
| 90 dana, i duže uz pretplatu | `BETA_GRANT_RETENTION_DAYS`, `deleteEndedGrants` |
| Brisanje naloga briše i zapis o pristupu | `deleteProfileData` u `db/queries/accountDeletions.ts` |
| Zahtevi za pristup 12 meseci, brojači 2 dana | `lib/compliance/retention.ts` |

Ako se nešto od ovoga promeni pre lansiranja, proveri i ovaj tekst.

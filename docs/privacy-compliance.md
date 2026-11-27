# Privacy, data map and legal requirements

> **Not legal advice and not a compliance claim.** Nothing below has been reviewed by a lawyer, and VEYA has **not been verified compliant** with any regime named here.
> The list tells counsel and the product owner what to check before each market. Terms and privacy texts in the app are drafts.

## 1. Data map (verified from code and docs)
| Data | Where processed / stored | Who can access | Retention | User deletion | Third parties |
|---|---|---|---|---|---|
| Email, password hash | API → Postgres | Owner (email); staff DB access | Until account purge (30 days after request) | Account deletion | SMTP provider (email address + link) |
| Sessions (token hash, truncated IP /24 /48, user agent) | Postgres | Owner | 30 days or revoke | Sign out / revoke / purge | none |
| Profile, preferences, follows, blocks, mutes | Postgres | Per privacy settings | Purge | Edit / delete account | none |
| Voice messages, voice posts, voice intro | Voice engine (processing, local), object storage (private bucket / local disk), served only via API | Participants / audience per rule | Until deleted or purge | Delete message/post; purge removes files | Storage provider you choose (S3-compatible) |
| Raw recordings in the voice studio | Voice engine disk | Owner only (token-scoped, since S1 fix) | **60 min unsaved**; saved until deleted | Delete in studio; no automatic purge of saved items on account deletion unless the purge job is run — **verify** | none |
| Video, images | API re-encode (ffmpeg) → storage | Per post audience | Until deleted/purge | Delete post / purge | Storage provider |
| Text messages | Postgres | Participants | Until deleted/purge | Delete for me/everyone | none |
| Reports: snapshot (365 d), evidence audio copy (90 d) | Postgres + storage | Staff only | As stated | Not deletable by the reporter/reported while retained | none |
| Moderation actions, appeals | Postgres | Staff; the person sees their own (not staff notes) | 2 years (purge) / cascade on account purge | Via account purge | none |
| Analytics events | Postgres, counters only | Staff via `pnpm metrics` (aggregate) | See analytics.md | Aggregate, no identities | none |
| Location | Country/time zone only, optional; **no precise location is collected** | Per privacy settings | Purge | Edit | none |
| Push subscriptions (if enabled) | Postgres | Owner/server | Until removed | Toggle off | Browser push services (FCM/Mozilla/Apple) — **off without keys, unverified** |

**No voice leaves your infrastructure** except to whichever storage provider and host you deploy on. No voice cloning. No E2EE.

## 2. Review answers
* **Audio processing:** local DSP engine (Python, WORLD/PSOLA); no external AI API. Token-scoped since S1.
* **Retention gaps to close:** (a) confirm account purge also deletes the person's *saved studio recordings* in the engine; (b) define backup retention (deleted data persists in backups until they roll off — state the period); (c) decide how long moderation records survive for legal defence.
* **Private media:** never public URLs; access rule evaluated per request.
* **User data access/export:** **not implemented** (no "download my data"). Needed for GDPR/UK GDPR/Kenya DPA/CCPA access and portability.
* **Consent:** terms + age checkbox at registration; no granular consent for voice analytics because none runs; push and location are opt-in. A voice/biometric consent question is open (below).

## 3. Legal checklist by launch market (to verify with counsel)
| Regime | Items to check | Gap today |
|---|---|---|
| **GDPR / UK GDPR** (EU/UK users) | Lawful basis per purpose; privacy notice; DPIA (voice = personal data; assess whether a voiceprint is *biometric* — VEYA does not identify people by voice, but confirm); processor contracts (host, storage, SMTP); international transfers; rights: access, erasure, rectification, portability, objection; breach notification (72 h); DPO/representative question; children (UK Age-Appropriate Design Code) | No data export; no DPA templates; no breach runbook; no DPIA |
| **EU Digital Services Act** | Notice-and-action mechanism; statement of reasons to affected users; internal complaint (appeal) system; point of contact; ToS clarity; transparency reporting; trusted flaggers | Appeals and reasons exist (Prompt 10); no formal notice form for illegal content, no transparency report, no contact page |
| **UK Online Safety Act** | Illegal-harms risk assessment, children's access assessment, reporting + complaints, proactive measures for priority offences (e.g. CSAM) | **None done**; no proactive detection |
| **Kenya Data Protection Act 2019** | Registration with the ODPC as data controller/processor; privacy notice; DPIA for high-risk processing; cross-border transfer rules; breach reporting (72 h) | Not registered; no DPIA |
| **Nigeria NDPA, Brazil LGPD, India DPDP, others** | Same pattern: notice, consent/basis, rights, local rules on transfers/children | Not assessed |
| **US: COPPA** | Under-13 data prohibition; the app is **16+ self-declared** (drafts say 16) — a checkbox is weak evidence of age; actual-knowledge handling needed (the `underage` report reason is urgent) | No age assurance; no under-age removal runbook |
| **US: CCPA/CPRA, state privacy laws** | Notice at collection, access/deletion/opt-out, no sale/share | No export |
| **US: NCMEC reporting (18 USC 2258A)** and equivalents (IWF, etc.) | Mandatory reporting of apparent CSAM once known | **No procedure, no hashing** — must exist before launch with user-generated media |
| **Voice/biometric laws** (e.g. Illinois BIPA, Texas CUBI, EU AI Act for voice synthesis transparency) | Whether voiceprints are collected; labelling of synthetic/processed audio | Musical voice is processed audio — label it (UI does distinguish "musical"); confirm with counsel |
| **App stores** (if wrapped) | UGC rules: report, block, EULA, moderation | Report/block/EULA draft exist |
| **Electronic communications / interception** | Call recording is **not** done; reports copy a voice *message*, not calls | Confirm wording in terms |

## 4. Documents needed before launch
Terms of Service, Privacy Policy, Community Guidelines, Cookie/storage notice (session cookie is strictly necessary; no ad/analytics cookies), Data Processing agreements with each vendor, Records of Processing, DPIA, breach-response plan, law-enforcement request policy, child-safety escalation runbook, moderator wellbeing policy.

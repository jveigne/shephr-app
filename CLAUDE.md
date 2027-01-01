# CLAUDE.md — shephr-app

## Vue d'ensemble

Monorepo des **applications d'un ministère** : c'est la surface utilisée par les fidèles et les dirigeants d'un ministère donné, par opposition au back-office plateforme (`shephr-webapp`).

```
shephr-app/
├── web/       « Espace ministère » — React 18 + Vite (SPA, déployée sur Vercel)
├── mobile/    Application Expo / React Native (iOS · Android · web Expo)
└── docs/      goals-test-plan.md
```

Les deux surfaces consomment le **même backend** `cmfipraise-backend` (Spring Boot 3.2 / Java 17) et **le même modèle de rôles**. Elles ne partagent aucun code : chaque dossier a son `package.json`, son `node_modules`, son i18n et sa copie des types API. Toute évolution de contrat doit donc être portée **des deux côtés** (voir « Points d'attention » n°1).

**Parité mobile → web (D-WEB-01, JP 27/10, lot « pro-plan »)** : l'Espace ministère web fait **tout** ce que fait l'app mobile, pour les mêmes rôles et sous les mêmes abonnements — une fonctionnalité ajoutée au mobile doit avoir son équivalent web. Seules exceptions, par décision : notifications push et leurs réglages par appareil (`app/notification-settings`), file hors ligne native des déclarations EVENTS, lecteur PDF natif et cache hors ligne des documents, mur « installer l'app », campagne `APP_UPDATE` et Dons / Trésorerie tant que `FEATURES.donations = false` (D-WEB-08). La connexion Google / Apple n'est **plus** une exception : boutons sur `/login` du web depuis D-PAY-06 (JP 28/10, lot « PAY »), masqués tant que leurs identifiants ne sont pas configurés. Lot « Offres » (27/10) : la page `/offres` et la saisie d'un code voucher sont **web seulement** (D-OFF-08, P-10) ; le Journal de la ville n'a **pas encore** d'écran mobile (écart M-01 du plan 05, à décider par JP : écran ou exception). Inventaire écran par écran : §14.2 n°9 de `cmfipraise-backend/docs/shephr/27_10_2026/02_Contrat_API_Abonnement_Ville.md`.

### Les trois dépôts de l'écosystème

| Dépôt | Rôle | Audience |
|---|---|---|
| `cmfipraise-backend` | API REST multi-tenant par `Ministry` | — |
| **`shephr-app`** (ici) | espace ministère (web) + app mobile | dirigeants & membres **d'un** ministère |
| `shephr-webapp` | back-office JExcellence, cross-tenant | `SUPER_ADMIN` plateforme uniquement |

### Répartition des rôles entre surfaces

| | mobile | web (`Espace ministère`) | `shephr-webapp` |
|---|---|---|---|
| Simple membre (`MEMBRE` + rattaché) | ✅ usage principal | ✅ espace membre (`MemberShell`) : « Mes objectifs », « Mon assemblée », « Mes actions » (vue dédiée, les actions de **son assemblée seule** — D-EVT-14), « Le Message de Bertoua » (répondre, corriger, rattraper — D-WEB-02), « Documents » (D-WEB-03) | ❌ |
| Personne **sans assemblée** (connectée, pays, ni `goalUnitId` ni rôle — lot « conf-pays », D-PAYS-10) | ✅ accueil réduit + onglet Évènements « ouverts à tous » | ✅ `MemberShell` limité à `/open-events`, `/member-settings`, `/member-contact` (n°25) | ❌ |
| Dirigeant (`DIRIGEANT_UNITE`→`DIRIGEANT_COORDINATEUR`) | ✅ | ✅ pilotage & administration de son périmètre ; `DIRIGEANT_UNITE` pilote les séances d'étude (D-WEB-02) ; `DIRIGEANT` / `SENIOR` / `COORDINATEUR` : « Suivi de la ville » et **souscription** de l'offre Néhémie (plan Église-ville, web seulement, D-WEB-07) ; tout manager : offre **Caleb** pour lui-même (`/hierarchy`, `/offres`, n°19) ; `DIRIGEANT_COORDINATEUR` : offre **Josué** pour lui-même, toutes les villes de sa nation (`/offres?offer=national`, n°25) ; `DIRIGEANT` / `SENIOR` / `COORDINATEUR` + SECRETARIAT : « Personnes à suivre » (`/follow-ups`, n°25) | ❌ |
| `LEADER` / `SECRETARIAT` (ministère-large) | ✅ | ✅ (lecture large ; `SECRETARIAT` crée nation/région/ville) ; « Suivi de la ville » des seules villes qui ouvrent droit, jamais de souscription (D-ABO-21) | ❌ |
| `superAdmin` | ✅ | ✅ (tous les codes de droit, jamais de verrou ni de souscription — D-ABO-27) | ✅ (active les villes à la main, `/facturation`) |

---

## Modèle de rôles (commun aux deux surfaces)

```ts
type ModuleRole =
  | 'MEMBRE'                  // 0
  | 'DIRIGEANT_UNITE'         // 1 — assemblée de maison
  | 'DIRIGEANT'               // 2 — ville (ex-« team leader »)
  | 'DIRIGEANT_SENIOR'        // 3 — région / état
  | 'DIRIGEANT_COORDINATEUR'  // 4 — nation
  | 'LEADER' | 'SECRETARIAT'  // 5 — ministère-large (VIEWERS, pas managers)
```

- ⚠ **`DIRIGEANT_LEADER` n'existe plus** (renommé `DIRIGEANT_SENIOR` au Lot 3.5) et `DIRIGEANT_UNITE` a été ajouté. Le `CLAUDE.md` du backend est encore partiellement sur l'ancienne nomenclature — **la vérité est `com.excellence.back.auth.ModuleRole`**.
- Un compte porte **un rôle par module** (`donationRole`, `goalRole`, potentiellement différents) + un booléen transverse **`superAdmin`**.
- **`managerRank(me)`** = rang max parmi les rôles **manager** uniquement ; `LEADER`/`SECRETARIAT` valent **0** en autorité (ils voient tout, n'administrent rien). Cette fonction est le miroir exact de `managerRank` côté backend — la modifier sans le backend crée des 403 silencieux.
- Helpers de gating (dans `authApi.ts` des deux surfaces) : `isLeaderRole`, `hasGoalsAccess`, `hasMemberGoals`/`hasMemberSpace`, `hasMinistryAccess` (web), `canManageStructure`, `canManageZones`, `canManageUnits`, `canManageUsers`, `isSecretariat`, `isCityLeader`, `isAssemblyLeaderOnly`, `assignableRoles`/`assignableLeaderRoles`, `isAttachedAccount` (Documents : `superAdmin`, rôle module > `MEMBRE` ou `goalUnitId` — même définition que `hasMinistryAccess || hasMemberSpace`), `ledAssemblyIds` (web : assemblées **dirigées**, miroir d'`AssemblyServiceImpl.isAssemblyLeader` — ⚠ `me.assemblies` n'est PAS cette liste, D-OFF-02), `isChainManager` (mobile : rang ≥ `DIRIGEANT_UNITE`, sans superAdmin ni LEADER / SECRETARIAT, verrou Caleb d'avance).

### Vocabulaire structurel (« Chantier B »)

Arbre à 4 niveaux — identifiants techniques inchangés, libellés métier nouveaux :

| Technique | Métier | Backend |
|---|---|---|
| `COUNTRY` | **Nation** | `org_country` |
| `ZONE` | **Région** ou **État** | `org_zone` |
| `LOCALITY` | **Ville** | `org_locality` |
| `UNIT` | **Assemblée de maison** | `org_unit` (`ASSEMBLY` uniquement) |

Le niveau `TEAM` est supprimé, le type d'unité `CENTER` aussi.

### Deux gating orthogonaux

1. **Rôle** (`ModuleRole` + périmètre géographique) — qui voit/écrit quoi.
2. **Abonnement au module** — `GET /api/me/accessible-modules` renvoie les codes accessibles (`DONATIONS`, `GOALS`, `MEMBER_CARE`, `ASSEMBLY`, `STUDY`, `EVENTS`, `DOCUMENTS`…). Un module non couvert est **invisible** (RG-06), pas juste désactivé. Côté backend, l'accès est aussi refusé par `@RequiresModule` (403 `MODULE_ACCESS_DENIED`).

Un utilisateur peut donc avoir le rôle requis **et** se voir refuser l'accès faute d'abonnement.
**Modules gratuits désactivables par ministère (D-OFF-01, JP 27/10, lot « Offres »)** : `ASSEMBLY`, `EVENTS`, `DOCUMENTS` et `MEMBER_CARE` sont devenus **gratuits et ouverts par défaut** (comme `GOALS` et `STUDY`) ; le SUPER_ADMIN peut en **couper** un pour **un** ministère (table `sub_module_exclusion`, back-office `/abonnements?ministryId=` › « Modules gratuits pour ce ministère ») — le code disparaît alors d'`accessible-modules` et le serveur répond 403 `MODULE_ACCESS_DENIED`. Les couvertures `sub_subscription` sur ces modules sont inertes. Les fronts ne changent pas de règle : ils lisent toujours `accessible-modules` (RG-06).

⚠ L'**abonnement payant** (facturation Stripe, Points d'attention n°16) n'est **pas** ce gating : payer n'ouvre aucun module (D-ABO-01, JP 23/10). L'accès reste la couverture `sub_subscription` activée à la main par le SUPER_ADMIN.
**Exception depuis le 27/10 (D-ABO-17, lot « pro-plan ») : les plans.** Une offre à `planCode` (`EGLISE_VILLE`) porte des **codes de droit** (`ETUDE_SUIVI`, `JOURNAL`, `EVENEMENTS_SUIVI`, `DOCUMENTS_PUBLICATION` — `MEMBER_CARE` retiré le 27/10, D-OFF-07) qu'un abonnement **ouvrant droit** donne à **sa ville** et à tout ce qu'elle contient ; `accessible-modules` gagne ces codes pour les comptes couverts. `sub_subscription` est complété, jamais écrit. Un troisième gating apparaît donc : **par ville** (`ETUDE_SUIVI`, et depuis le lot « Offres » `JOURNAL` et `EVENEMENTS_SUIVI` — Points d'attention n°17 / 19), et un quatrième, **personnel** : `HIERARCHIE_SUIVI` (offre Caleb, axe **chaîne**, n°18 / 19).
**L'Étude est gratuite depuis le 27/10 (D-ETU-50)** : `STUDY` est `free` côté backend et figure dans `accessible-modules` de tout compte ; les fronts ne lisent plus ce code (garde = flag + compte rattaché).

---

## Authentification (commune)

```
POST /api/church/auth/login      { identifier, password } → { token, user }
POST /api/church/auth/register   inscription libre (compte non rattaché) → enchaîne sur /join
GET  /api/church/auth/me         → MeResponse (rôles, périmètre, langue, noms résolus)
DELETE /api/church/auth/me       suppression RGPD → { mode: 'DELETED' | 'ANONYMIZED' }
GET  /api/cmfipraise/auth/invitation/{token}            + POST .../accept
GET  /api/cmfipraise/auth/invitation/code/{shortCode}   + POST .../code/accept
GET  /api/me/accessible-modules  → { moduleCodes: [] }
POST /api/auth/oauth/google | /apple   connexion Google / Apple — mobile seulement
POST /api/auth/password/forgot | /reset   mot de passe oublié (fromApp 'SHEPHR') — mobile ET web (D-WEB-05)
GET  /api/church/entitlements?nodeId=     droits d'un nœud (codes, canSubscribe, abonnements de la ville) — D-ABO-23
```

**Mot de passe oublié (web, D-WEB-05, JP 27/10)** : pages publiques `/forgot-password?identifier=` et `/reset-password?identifier=` (`pages/ForgotPassword.tsx`, `ResetPassword.tsx`, gabarit `components/AuthPageLayout.tsx`), `services/passwordResetApi.ts`, erreurs par `code` dans `utils/passwordResetErrors.ts` (port du mobile). La réponse de `forgot` est toujours 202 : ne jamais dire « compte introuvable ». `reset` renvoie l'`AuthResponse` du login → `establishSession` puis `utils/authRouting.routeAfterLogin`. `/auth/password/` est dans `CREDENTIAL_ENDPOINTS` d'`apiClient` (un 401 n'y est pas une session expirée).

**Google / Apple (mobile)** : `components/auth/SocialSignInButtons.tsx` (écran `(auth)/login`) + `services/socialSignIn.ts` / `socialAuthApi.ts`. Depuis D-ABO-14 (JP 23/10, lot ABO8, renverse la décision 2 du 15/10), la connexion fédérée est **ouverte à tous les comptes**, rôles compris (superAdmin, dirigeants, LEADER, SECRETARIAT, trésoriers) : `PrivilegedAccountPolicy` est supprimée côté backend et `PRIVILEGED_ACCOUNT_REQUIRES_PASSWORD` n'est plus levé (traduction conservée dans `mobile/utils/socialAuthErrors.ts`). Les boutons ne dépendent que de la plateforme et des fournisseurs, jamais du rôle. `shephr-webapp` reste au mot de passe.

**Google / Apple (web, D-PAY-06, JP 28/10 — lève l'exception D-WEB-01 sur ce point)** : `components/SocialSignInButtons.tsx` sous le formulaire de `/login` (séparateur « ou »), donc sur le parcours « Se connecter pour payer » de `/offres` ; Google Identity Services (`accounts.google.com/gsi/client`, popup, `credential` → `POST /api/auth/oauth/google`) et Sign in with Apple JS (popup, `nonce` = SHA-256 hex d'un `rawNonce` aléatoire → `POST /api/auth/oauth/apple`), `app: 'SHEPHR'` (`services/socialAuthApi.ts`, port du mobile). Réponse = login Shephr → `establishSession` → `routeAfterLogin` avec le `next` conservé (RG-PAY-44). Identifiants dans `config/oauth.ts` : `VITE_GOOGLE_WEB_CLIENT_ID`, `VITE_APPLE_SERVICES_ID` + `VITE_APPLE_REDIRECT_URI` (placeholders `REMPLACER_…`, non fournis par JP) — chaque bouton est **masqué** tant que sa valeur est vide ou commence par `REMPLACER_`, et son SDK n'est chargé que s'il est affiché ; backend : `GOOGLE_CLIENT_IDS` (y ajouter le client Web), `APPLE_WEB_CLIENT_IDS`, `APPLE_WEB_REDIRECT_URI`. Ne pas en inventer. Erreurs par code : `utils/socialAuthErrors.ts` (`login.social.errors.*`) ; popup fermée → aucun message. Mêmes boutons sur `/signup` depuis D-FIX-3A (JP 29/10), masqués de la même façon ; `next` vers `/offres?offer=…` conservé après l'inscription, après Google / Apple et dans le lien vers `/login` (« Créer un compte » de `/offres` et de `/login` le transmet). D-PAY-08 : l'identifiant reste `username` (une adresse email dans les faits). D-PAY-10 (JP 28/10) : il **sert d'email** quand `t_user.email` est vide (envois, caisse) et la connexion Google / Apple de l'app Shephr retrouve aussi un compte par cet identifiant (n°21) ; refus `409 ACCOUNT_LINK_AMBIGUOUS`, traduit depuis D-MKT-05 (web `login.social.errors.linkAmbiguous`, mobile `auth.social.errors.ACCOUNT_LINK_AMBIGUOUS`).

**Confirmation de liaison par code (D-MKT-05, JP 28/10 — n°22)** : sur l'app Shephr, quand Google / Apple retrouverait un compte par une adresse **non prouvée** (`username` sans `username_verified_at`, ou `t_user.email` sans `email_verified_at`), le serveur ne lie rien et répond **202** `{ status: 'LINK_CONFIRMATION_REQUIRED', challengeId, maskedEmail }` + code à 6 chiffres par email ; `POST /api/auth/oauth/link/confirm { challengeId, code }` → `AuthResponse` + liaison du seul `sub` du défi + preuve posée (ensuite liaison directe) ; `POST /api/auth/oauth/link/resend`. Fronts : `LinkConfirmModal` (web `components/`, mobile `components/auth/`), `challengeId` **en mémoire seulement**, erreurs `LINK_CODE_INVALID` 422 / `LINK_CHALLENGE_INVALID` 410 / `TOO_MANY_REQUESTS` 429 traduites (web `login.social.linkConfirm.*`, mobile `auth.social.linkConfirm.*`). L'app CMFIPraise lie toujours directement par `t_user.email`.

**Jeton de passage app → web (D-PAY-05, JP 28/10)** : « En savoir plus » d'un compte connecté sur mobile ouvre `/offres?offer=…#handoff={jeton}` (usage unique, 2 min, haché côté serveur, créé par `POST /api/church/auth/handoff`). `utils/handoff.useHandoffExchange` (appelé en tête d'`OffersPage`) efface le fragment **avant** tout appel réseau (`history.replaceState`), l'ignore si une session web existe, sinon `POST /api/church/auth/handoff/exchange` (public, Bearer ignoré) → `establishSession` ; tout échec (410 `HANDOFF_INVALID`, 429) = page publique, aucun message ; après succès, bandeau « Connecté en tant que … — Ce n'est pas vous ? Se déconnecter » (RG-PAY-14). Le jeton ne porte aucune URL (pas de redirection ouverte).

⚠ **Identités séparées par application (JP 30/07)** : Shephr s'authentifie sur son **propre identifiant** (`t_user.username`), **jamais** sur l'email. Les écrans affichent « Email » — c'est un libellé, pas un contrat : la saisie part dans `identifier`. Deux comptes distincts peuvent porter la même chaîne, un par application.
*(À ne pas confondre avec `shephr-webapp`, qui se connecte lui sur `/api/cmfipraise/auth/login` par email.)*

Le `MeResponse` porte le périmètre **par IDs** (`goalUnitId`, `goalCityId`/`goalCityIds`, `goalZoneId`/`goalZoneIds`, `goalCountryIds`, `coordinatedCountryIds`) **et par noms déjà résolus** (`unitNames`, `cityNames`, `zoneNames`, `countryNames`) pour l'affichage — préférer les noms résolus plutôt que de re-requêter la structure.

---

## `web/` — Espace ministère

### Stack
React 18 · Vite 5 (`@vitejs/plugin-react`) · TS **strict** · react-query 5 · react-router 6 · **axios** · react-i18next · `react-simple-maps` + `d3-geo` (carte des nations). Aucune librairie UI : primitives maison (`components/ui.tsx`) + `theme/styles.css`.

### Structure

```
web/src/
├── App.tsx              Routes + QueryClient (staleTime 30 s, retry 1, pas de refetch on focus)
├── AppShell.tsx         Espace dirigeant — garde `canAccessWeb` (= hasMinistryAccess **ou** administrateur délégué, n°30)
├── MemberShell.tsx      Espace membre minimal — garde `canAccessMemberSpace`
├── config/features.ts   Flags de livraison { donations: false, goals: true, assembly: true, events: true, study: true }
├── config/links.ts      Domaine des liens universels (`VITE_SHARE_BASE_URL`, P1 Documents) ; config/stores.ts liens stores (P2)
├── components/          ui.tsx (Button…TopBar, Picker, Table, Modal, Drawer), charts.tsx,
│                        NationsMap, GoalTimeline, YearPicker, GeoPicker, CountryDialPicker,
│                        SupervisorCard, Sidebar, Toast, Icon/icons, LangSwitch,
│                        Event{Declare,Detail,Form,PeriodFilter,StatsDrill}, EventsTable (module EVENTS),
│                        MySubscriptionsLink (« Mes abonnements » des deux shells, si le compte paie un abonnement),
│                        StudyQuestionList (questions d'étude : saisie, avis, lecture — port du mobile), StudyLiveBadge
│                        (pastille « En cours »), LockedFeature (verrous Néhémie / Caleb : caisse + « J'ai un code » + prix local ; `HierarchyLockedCompact`, hook `useCalebLockedAssemblies`), VoucherRedeemModal (saisie d'un code voucher + reçu, `LocalPriceLine` — D-OFF-08), NotificationGate
│                        (rappels + campagnes, D-WEB-06), BulkReminderModal (relance groupée Goals), AuthPageLayout
├── hooks/useAuth.tsx    AuthProvider (token, me, login/register/establishSession/refreshMe/logout)
├── i18n/                index.ts + locales/{fr,en}.json
├── pages/               voir routes ci-dessous (dont Study.tsx — accueil de l'étude ; StudySession.tsx — une séance ;
│                        CityStudy.tsx — suivi de la ville ; Documents.tsx ; ForgotPassword / ResetPassword ;
│                        Billing.tsx — retour Stripe, mes abonnements ; Offers.tsx — page publique `/offres`, n°19 ;
│                        Organisation.tsx et FirstPasswordChange.tsx, n°30 — composants dans `components/organisation/`)
├── services/            apiClient (axios + interceptors) + 1 module par domaine
└── utils/               format, download, isoNumeric, meetingReport (texte du CR, §5.4),
                         events (dates locales, périodes, libellés de type, messages d'erreur EVENTS),
                         documents (visitorId, plateforme, journal du lecteur public, `safeDocumentNext`),
                         documentFolders (arbre des dossiers, port du mobile), studyAccess (SEUL point de
                         décision de l'accès à l'étude), studyDraft (brouillon localStorage), authRouting
                         (`safeNext`, `routeAfterLogin`), passwordResetErrors, assemblyJournal (+ journal d'UNE
                         assemblée), printHtml
web/api/document-page.ts Fonction Vercel : `/d/{slug}` avec balises OpenGraph (D-DOC-10), réécrite par vercel.json avant la règle SPA
web/public/.well-known/  apple-app-site-association + assetlinks.json (liens universels `/d/*` ; `/e/*` à n'ajouter **qu'avec** la route mobile `app/e/*`, sinon iOS ouvre l'app sur « route introuvable »)
```

### Routes et gardes

| Zone | Routes | Garde |
|---|---|---|
| **Publique** | `/` (landing), `/login`, `/forgot-password`, `/reset-password` (D-WEB-05), `/signup`, `/activate`, `/invitation/:token`, `/delete-account` (+`/supprimer-compte`), `/privacy` (+`/confidentialite`), `/d/:slug` (lecteur d'un document partagé, `pages/DocumentReader.tsx`, chargé en `lazy` — aperçu pour un visiteur ou un compte non rattaché, **document complet pour un compte connecté et rattaché** depuis D-WEB-04), `/offres` (offres Caleb / Néhémie **et paiement**, `pages/Offers.tsx`, `?offer=caleb|nehemie[&annule=1]`, fragment `#handoff=` — n°19, D-PAY-01..07), `/abonnements` (**redirige** vers `/offres` depuis O12) | aucune |
| **Facturation** (hors shell) | `/abonnements/retour?ref=`, `/abonnements/mes-abonnements` | authentifié, **tout compte**, rattaché ou non (D-ABO-05/07) ; sans session → `/login?next=` |
| **Onboarding** | `/join` (accepte `?next=/d/…` : retour au document après rattachement) | authentifié, **hors shell** (compte sans rattachement) |
| **`MemberShell`** | `/my-goals`, `/my-assembly` (`FEATURES.assembly` + abonnement `ASSEMBLY`), `/my-actions` (`FEATURES.events` + abonnement `EVENTS` ; vue membre dédiée `pages/MyActions.tsx`, distincte de `/events` — D-EVT-14), `/my-study` et `/my-study/session/:id` (`FEATURES.study` + compte rattaché, **plus d'abonnement** — D-ETU-50 ; `pages/Study.tsx`, `StudySession.tsx`), `/my-documents` (abonnement `DOCUMENTS` + compte rattaché, garde dans la page et le menu — D-WEB-03), `/member-settings`, `/member-contact` | `goalRole === 'MEMBRE'` **et** `goalUnitId` |
| **`AppShell`** | `/organisation?cityId=&tab=assemblies|accounts|teams|centres|quartiers|admins|follow` (n°30 ; onglets selon les `capabilities` du serveur), `/dashboard`, `/donations`, `/goals`, `/assembly`, `/study`, `/study/session/:id`, `/study/city?localityId=&tab=overview|members|stats|journal|events|subscription` (`/study` et `/study/session/:id` sous `FEATURES.study` ; `/study/city` = « Suivi de la ville » — Bertoua, Journal de la ville, Évènements, Abonnement — D-WEB-07 / P-08, **ne dépend plus** de `FEATURES.study`), `/events`, `/member-care`, `/documents` (comme `/my-documents`), `/users`, `/structure/{ministeres,pays,zones,localites,unites}`, `/hierarchy` (+ `/hierarchy/leadership`, `/hierarchy/vie` — n°20), `/requests`, `/exports`, `/settings`, `/contact` | `hasMinistryAccess` = `superAdmin` ou tout rôle module > `MEMBRE` |

`/delete-account` et `/privacy` sont **exigées par Google Play** — ne pas les supprimer ni les mettre derrière une garde. `/d/:slug` est la cible des **liens universels** des Documents (voir Points d'attention n°14) : publique elle aussi, jamais derrière une garde (la page choisit elle-même aperçu ou document complet). `/offres` aussi (lien du pied de page de la landing, cible du « En savoir plus » mobile — D-OFF-11) ; `/abonnements` reste une redirection vers elle. `/study/city` est l'URL d'annulation de la caisse Stripe d'un plan (`&annule=1`) et du retour du portail (`&tab=subscription`), composées par le serveur : ne pas la renommer sans le backend.

**`NotificationGate` (D-WEB-06)** est monté dans `AppShell` **et** `MemberShell` (jamais sur une page publique) : une modale à la fois — campagnes `INFO` / `PROMO` (`/api/notifications`, `APP_UPDATE` filtrée, `version` non envoyée, « Plus tard » = 3 jours dans `localStorage` `shephr.campaigns.state`), puis rappels personnels non lus (`/api/church/me/notifications/unread`, OK = lu, « Voir » seulement pour `GOAL_REMINDER` → `/goals` ou `/my-goals`).

### Feature flags (`config/features.ts`)

```ts
export const FEATURES = { donations: false, goals: true, assembly: true, events: true, study: true } as const;
```

Flags de **livraison client**, pas de configuration produit — leur historique est documenté en tête du fichier (« Member Care only » JP 2026-06-27, puis mise en avant des Goals JP 2026-07-10, puis Évènements lot E8 du 14/10, puis Étude `study` lot ETU9 du 23/10). Ils pilotent : les routes (`App.tsx`), les entrées de menu (`Sidebar.tsx`, `MemberShell.tsx`) et la page d'accueil `HOME`. Réactiver un pan = repasser le flag à `true` (rien d'autre à toucher). `assembly` et `events` sont **en plus** gatés par `accessible-modules` (RG-06) : flag à `true` ne suffit pas à afficher le menu (depuis D-OFF-01 ces modules sont gratuits : seule une exclusion du ministère les retire). `study` ne l'est plus depuis D-ETU-50 (JP 27/10, Étude gratuite) : garde = flag + `isAttachedAccount(me)`, décidée **uniquement** dans `utils/studyAccess.useStudyAccess`, et l'entrée de menu exige en plus un `/study/catalog` non vide (`useStudyMenuVisible`, D-ETU-54). Les flags gardent leurs valeurs pendant le lot « pro-plan » (JP-3) : les Dons restent masqués, donc non portés sur le web (D-WEB-08).

### Services

| Fichier | Domaine |
|---|---|
| `apiClient.ts` | axios, `baseURL = VITE_API_BASE_URL ?? ''`, injection du Bearer, **interception globale des 401** |
| `authApi.ts` | auth, invitations, helpers de rôles, `getAccessibleModules` |
| `adminApi.ts` | utilisateurs (`/api/church/admin/users`) + structure org (`/countries`, `/zones`, `/localities`, `/units`, `/continents`, `/ministries`) |
| `goalsApi.ts` | module Goals — pledges, progress, faith, agrégats, timeline, drill, deadlines, rappels ; relance **groupée** des non-soumis (`fetchReminderScopes`, `sendBulkReminder` — `/api/church/goals/reminders/scopes|bulk`, port du mobile, bouton « Relancer » de `/goals`) |
| `memberCareApi.ts` | suivi pastoral (`/api/church/member-care`) — fiches adressées par **`userId`** du membre (refonte 23/09) ; lecture = assemblée gratuite + chaîne Caleb (D-OFF-06, n°12) |
| `assemblyApi.ts` | Vie d'assemblée (`/api/church/assembly`, module `ASSEMBLY`) — assemblées, roster, réunions/CR, modules d'enseignement, avancement ; **Étude** (`/study/**`, plan 21/10, **gratuite** depuis D-ETU-50) : catalogue, séances, résultats, copies papier, ajustements, avancement **et**, depuis D-WEB-02 (D-ETU-14 levée), pilotage (`openStudySession`, `startStudyCorrection`, `finishStudySession`, `cancelStudySession`) et réponse (`putMyStudyAnswers`, `reviewMyStudyAnswer`, `submitStudyCatchUp`) — mêmes noms et corps que le mobile ; **suivi de la ville** (`listStudyLocalities`, `getStudyLocality{Overview,Stats}`, `listStudyLocalityMembers`, `downloadStudyLocalityExport` en blob — web seulement) ; lot « Offres » : `AssemblyUnit.free`, `MeetingSummaryLite` (`attendeeCount`, **aucun nom** — `listMeetingsInRange`, `listLocalityMeetings`), `AssemblyLocality` / `listAssemblyLocalities` (`GET /assembly/localities`), `getLocalityMeetingStats` (`/locality/{id}/stats`) ; lot « JRN » (n°27) : `AssemblyGuest` / `MeetingGuest`, `listAssemblyGuests` / `createAssemblyGuest` / `updateAssemblyGuest` / `deleteAssemblyGuest` (`/units/{id}/guests`, `/guests/{id}`), `MeetingRequest` + `guestIds` / `notes` / `prayerTopics`, `MeetingDetail` + `guests` / `notes` / `prayerTopics` / `prayerTopicsVisible`, sous-comptes `withoutAppCount` / `invitedCount` (`MeetingSummary`, `Lite`) et `withoutAppTotal` / `invitedTotal` (`UnitMeetingStats`) ; mobile : `assemblyErrorMessage` exporté, `toMeetingDetail` |
| `documentsApi.ts` | Documents (module `DOCUMENTS`) — lecture **publique** par lien (`/api/public/documents/{slug}`, `/preview`, `/events`) pour le lecteur `/d/:slug` ; depuis D-WEB-03 / 04 : `listDocuments`, `getDocumentCategories` (espace Documents) et `getDocumentFile` (`/api/church/documents/{slug}/file`, PDF complet d'un compte rattaché), `documentPdfFileName`, `downloadPdfFromUrl`. Miroirs de `DocumentDtos` |
| `eventsApi.ts` | Évènements & recensement (`/api/church/events`, module `EVENTS`) — types, `/me/scopes`, déclarer/programmer (idempotent sur `clientId`), « Mes actions », agenda, détail, clôture, « à vérifier », statistiques (`EventStats.children: ChildStats[] | null` + `childrenLocked`, D-OFF-12). Miroirs de `EventDtos` |
| `billingApi.ts` | Abonnements payants (`/api/public/billing/offers`, `/api/church/billing/**` : aperçu de code `?period=`, caisse — `checkout(offerCode, promo, { localityId, period })` pour un plan —, abonnements (+ `planCode`, `localityId`, `localityName`, `source`), portail Stripe, factures + PDF). Miroirs du contrat §10 (`BillingDtos`). Ne touche jamais `accessible-modules`. Lot « Offres » : `BillingSource` + `VOUCHER`, `BillingSubscription.manualEndDate`, `PublicPlan` / `getPublicPlans()` (`GET /api/public/billing/plans`), `redeemVoucher()` (`POST /api/church/billing/vouchers/redeem`), `normalizeVoucherCode` ; `getPublicOffers` / `BillingOffer` supprimés (O12) |
| `entitlementsApi.ts` | Droits par nœud (`GET /api/church/entitlements?nodeId=`, D-ABO-23) — miroirs `EntitlementDtos` (avec `PlanOffer` / `plans`, absents du mobile), `moduleAccessDenied(err)` / `studyCityAccessDenied(err)` (lecture du 403 enrichi, identiques au mobile) ; lot « Offres » : `PlanOffer.localPriceLabel` / `PersonalPlan.localPriceLabel` (web seulement), `ENTITLEMENT_JOURNAL` / `ENTITLEMENT_EVENEMENTS_SUIVI`, `cityJournalAccessDenied`, `cityEventsAccessDenied` |
| `passwordResetApi.ts` | mot de passe oublié (`/api/auth/password/forgot`, `/reset`, `fromApp: 'SHEPHR'`) — D-WEB-05 |
| `notificationsApi.ts`, `appNotificationsApi.ts` | rappels personnels non lus (`/api/church/me/notifications`) et campagnes (`/api/notifications`, `app: 'Shephr'`) pour `NotificationGate` — D-WEB-06 |
| `donationApi.ts`, `statsApi.ts` | dons + statistiques (masqués par `FEATURES.donations`) |
| `joinRequestsApi.ts`, `structureRequestsApi.ts` | demandes de rattachement / de création de structure |
| `leadersApi.ts` | organigramme, superviseur, discipulat ; demandes de supervision descendantes (`/leaders/me/supervision`, `…/supervision-requests/**`, n°20) |
| `contactApi.ts` | `GET /api/app/contact` (coordonnées de support pilotées par le back-office ; + `paymentWhatsappNumber` / `paymentWhatsappUrl`, relais Mobile Money de `/offres`, `null` = bouton masqué — D-PAY-03) |
| `socialAuthApi.ts` | connexion Google / Apple du web (`/api/auth/oauth/google|apple`, `app: 'SHEPHR'`) — D-PAY-06 ; `authApi.exchangeHandoff` = échange du jeton de passage (D-PAY-05) |

**Gestion de session** : sur 401 d'un appel authentifié, `apiClient` purge le token et délègue à `setSessionExpiredHandler` (posé par `AuthProvider`) qui vide le cache react-query et navigue en SPA vers `/login?next=…`. Les endpoints de `CREDENTIAL_ENDPOINTS` (`/auth/login`, `/auth/register`, `/auth/invitation`, `/auth/password/`, `/auth/oauth/`, `/auth/handoff` — ces deux derniers depuis D-PAY-05 / 06) sont exclus : un 401 y signifie « identifiants refusés », pas « session expirée ». Ne pas ajouter `/auth/me` à cette liste.

**Changement d'utilisateur** : `establishSession` et `logout` appellent `queryClient.clear()` — le cache est scopé au périmètre du compte, une fuite ferait voir à un dirigeant de zone les données d'un coordinateur.

---

## `mobile/` — application Expo

### Stack
Expo SDK 57 · React Native 0.86 · React 19.2 · **expo-router** (routing par fichiers, `typedRoutes`) · axios · AsyncStorage · react-i18next · react-native-svg · reanimated. Fonts Google : **Fraunces** (serif, titres/montants), **Inter** (corps), **JetBrains Mono** (codes/références).

### Structure

```
mobile/
├── app/                        expo-router
│   ├── _layout.tsx             Stack racine + providers (Language, Auth) + fonts + splash
│   ├── index.tsx               Redirection /(tabs)/home ↔ /(auth)/login
│   ├── (auth)/                 login · signup · activate (code court) · join (rattachement)
│   ├── (tabs)/                 home · donations · goals/ · leader/ · assembly/ · events/ · care/ · profile
│   ├── declare.tsx             modale de déclaration de don
│   ├── donation/[id].tsx, donation/edit/[id].tsx
│   ├── events/                 declare (modale) · mine (« Mes actions ») · plan (modale) · [id] (détail)
│   ├── d/[slug].tsx            lecteur d'un document partagé (lien universel `/d/{slug}?r=`, module DOCUMENTS)
│   ├── documents/index.tsx     espace Documents (tuile d'accueil `hasDocuments`, pas un onglet — D-DOC-14)
│   ├── (billing/ supprimé)     « Mes factures » retiré le 27/10 (D-OFF-10) : plus aucun montant sur mobile
│   ├── study/                  Étude de l'assemblée (tuile « Le Message de Bertoua ») : index · session/[id] (3 temps) · results/[id] · progress
│   │                           · city (« Suivi de la ville », lecture seule, sans export ni paiement — lot « pro-plan »)
│   │                           · local/[clientId] (copie ou séance du pilote faite SANS réseau — n°29) · history (lot HIS)
│   ├── sync.tsx                « Synchronisation » / « Non synchronisé » (hors ligne, n°29)
│   ├── hierarchie/             index (page 1 « But quinquennal ») · leadership (page 2, remplace `superviseur.tsx`, supprimé) · vie (page 3, Caleb) — n°20
│   ├── structure.tsx, membres.tsx, invite.tsx
├── components/                 UI atomiques + NotificationGate + GoalAggregates + EventQueueBlocks (écritures EVENTS gardées sur le téléphone), Event{Agenda,Form,Row,PeriodPicker,StatsDrill}… + StudyQuestionList (questions d'étude : saisie, correction, ajustement)
│                               + FeatureLock (verrou générique : texte neutre, nom de l'offre `offer`, lien « En savoir plus » `learnMore` → `/offres`, D-OFF-11 ; compte connecté : jeton de passage `#handoff=`, D-PAY-05)
│                               + StudyCityLock (verrou Néhémie ETUDE_SUIVI / EVENEMENTS_SUIVI : aperçu flouté fictif `expo-blur`) + CalebAssemblyLock (CR / Member Care d'une autre assemblée)
│                               — AUCUN bouton, prix, montant ni champ de code (seules exceptions : les boutons d'année offerte `PlanTrialButton` — Caleb via `CalebTrialButton`, Néhémie par ville ; Josué après conf-pays —, sans prix — n°26)
│                               + documents/PdfReader (react-native-pdf, chargé seulement si le module natif est présent ; `.web.tsx` pour Expo web)
│                               + OfflineSync (déclencheurs de synchro, ne rend rien) + OfflineBanner (bandeau global au-dessus du Stack) — n°29
├── contexts/                   AuthContext (token, me, modules, hasMemberCare, hasAssembly, hasStudy, hasEvents, hasDocuments) · LanguageContext
├── constants/                  categories, goalCategories, dialCodes, contact, links (`SHARE_DOMAIN`, P1 Documents ; `offersUrl(offer, handoff?)` → `https://{SHARE_DOMAIN}/offres?offer=…[#handoff=…]`, D-OFF-11 / D-PAY-05 — seul point qui compose ce lien), features(⚠ inutilisé)
├── hooks/                      useGoalsData (agrégat pledges + progress, `GoalLine`) · useDonationCategories ·
│                               useEventCatalog (types + nœuds de saisie EVENTS, ressources hors ligne `events.types` / `events.scopes`) ·
│                               useCalebAssemblyGate (assemblées dirigées non listées par le serveur → verrou Caleb d'avance)
├── services/                   apiClient + modules API (dont eventsApi) + eventQueue (ne garde que `newEventClientId`, `isOnline` et la lecture de l'ancienne file, migrée — n°29)
│                               + sessionCache (dernier profil connu, lancement hors ligne)
│                               + documentsApi + documentReadCache (relecture hors ligne des documents, par compte, ≤ 50 / 150 Mo — n°29)
│                               + returnTarget (retour après connexion sur un lien universel, générique `/d/*` · `/e/*`)
│                               + offline/ (socle hors ligne, n°29 : ownedStore · network · useOfflineResource · outbox · orchestrator ·
│                               syncStatus · session · lotKit (outils communs des lots) ; Bertoua : studyPackage · studyLocal · studySync ; un fichier
│                               d'enregistrement par lot OFF-2..5 : events · assembly · goals · care · teaching · documents, + leurs
│                               magasins / caches `*Local`, `*Cache`, `assemblySync|Pack|View`, `careKit`) — `studyDraft` supprimé (migré, D-HL-10)
│                               (billingApi **supprimé** le 27/10, D-OFF-10 — ses enums `BillingSubscriptionStatus` / `BillingSource` (+ `VOUCHER`) / `BillingPeriod` vivent dans entitlementsApi)
│                               + entitlementsApi (miroirs du 27/10 SANS `PlanOffer`, `plans` ni `localPriceLabel` ; `moduleAccessDenied`, `cityEventsAccessDenied`, `cityJournalAccessDenied`)
├── theme/                      colors.ts (moss/parchment/earth/ink) + typography.ts + radii
├── utils/                      format, dialogs, demandes, meetingReport (texte du CR), events, eventErrors, offlineErrors, studyScoring
│                               (note provisoire, portage fidèle de StudyServiceImpl — n°29), i18n/ (fr + en)
└── docs/architecture.md        ⚠ partiellement obsolète (voir Points d'attention n°6)
```

### Onglets et visibilité (`app/(tabs)/_layout.tsx`)

| Onglet | Condition (`href: … ? path : null`) |
|---|---|
| `home`, `profile` | toujours |
| `donations` | `hasDonations` (abonnement `DONATIONS` — RG-06) |
| `goals` | `hasGoals` (dirigeant+ Goals) **ou** `hasMemberGoals(me)` (membre rattaché) |
| `leader` (« Trésorerie ») | `hasDonations && isTreasurer` (jamais `isLeader`) |
| `assembly` (Vie d'assemblée) | `isLeader && hasAssembly` (`ASSEMBLY`, gratuit depuis D-OFF-01 sauf exclusion du ministère) — contenu : assemblée gratuite + chaîne Caleb ; assemblées dirigées non listées « verrouillées » (`useCalebAssemblyGate`) |
| `events` (Évènements) | `canDeclareEvents(me) && hasEvents` (`EVENTS`, gratuit depuis D-OFF-01) — contenu selon le rôle (D-EVT-14, JP 14/10) : agenda + statistiques si `isLeader` (dirigeants, LEADER/SECRETARIAT, superAdmin) ; sinon `EventMemberView`, la vue de son assemblée (spec §6.1), la même que `app/events/mine` |
| `care` (suivi pastoral) | `isLeader && hasMemberCare` (`MEMBER_CARE`, gratuit depuis D-OFF-01) — mêmes verrous Caleb que l'onglet `assembly` |
| `demandes` | **commenté** dans le code |

Les **Documents** ne sont **pas** un onglet (D-DOC-14) : tuile de `home` si `hasDocuments` (abonnement `DOCUMENTS`) **et** `isAttachedAccount(me)`, vers `app/documents`.
De même, l'**Étude de l'assemblée** n'est pas un onglet : tuile « Le Message de Bertoua » de `home` si `hasStudy && isAttachedAccount(me)` **et** `/study/catalog` non vide (D-ETU-54), vers `app/study`, pastille « En cours » si `/study/me` porte une séance ouverte. Depuis D-ETU-50 (JP 27/10, Étude gratuite), `AuthContext.hasStudy` = `isAttachedAccount(me)` — il ne lit plus le code `STUDY` ; un refus serveur (interrupteur plateforme `STUDY` coupé → 403) masque la tuile, une panne réseau garde la dernière valeur connue. La suggestion de chapitre du CR (`assembly/form.tsx`, D-ETU-30) est donc tentée pour tout compte rattaché (une erreur = pas de suggestion).

Un onglet masqué se fait avec `href: null`, pas en retirant le `<Tabs.Screen>`.

### NotificationGate

Monté au-dessus des tabs : une seule modale à la fois, dans l'ordre (1) campagnes serveur `APP_UPDATE`/`INFO`/`PROMO` (snooze 3 jours, re-check au premier plan), puis (2) rappels personnels non lus. Endpoints `/api/notifications` et `/api/church/me/notifications`. Équivalent web : `web/src/components/NotificationGate.tsx` (D-WEB-06, sans `APP_UPDATE` ni push).

### URL de l'API (piège classique)

`app.json` › `extra.API_URL` pointe **la production Railway**. `services/apiClient.resolveApiUrl()` ne bascule sur l'IP du poste de dev (dérivée du `hostUri` Metro, port 8080) **que si** la valeur configurée contient `localhost`. Donc, en l'état, `expo start` tape la **prod**, y compris sur simulateur. Pour développer contre un backend local : passer `extra.API_URL` à `http://localhost:8080` (et ne pas committer ce changement).

**Tester l'app dans le navigateur, au format téléphone (JP 27/10)** : `cd mobile && npm run web:local` (`scripts/web-local.sh`) lance Expo web sur le port **8081** (origine CORS du profil `local`) contre `http://localhost:8080` et ouvre une fenêtre Chrome 430×932. L'URL passe par la variable `SHEPHR_API_URL`, lue par `app.config.js`, qui surcharge `extra.API_URL` sans toucher à `app.json` (autre backend : `SHEPHR_API_URL=https://… npm run web:local`). Le script passe `--clear` : la config est inlinée dans le bundle web et Metro resservirait sinon un bundle en cache pointant la prod. Le backend local se lance à part.

---

## Build & run

```bash
# --- Espace ministère (web) ---
cd web && npm install
npm run dev            # http://localhost:5173 (proxy /api → localhost:8080)
npm run build          # tsc -b && vite build
npm run lint
npx tsc --noEmit       # typecheck seul

# --- Mobile ---
cd mobile && yarn install     # packageManager: yarn 1.22
npx expo start                # + i / a / w
npm run android | ios | web
npm run lint                  # expo lint
npm test                      # tests du hors ligne et des offres (node --test, aucune dépendance)
npx tsc --noEmit

# --- Backend attendu en local ---
cd ../cmfipraise-backend
mvn spring-boot:run -Dspring-boot.run.arguments="--spring.profiles.active=local"   # JDK 17 obligatoire
```

Variables : `VITE_API_BASE_URL` pour `web/` (⚠ nom différent de `VITE_API_URL` dans `shephr-webapp`) ; `extra.API_URL` d'`app.json` pour le mobile. Aucun `.env` n'est versionné.

**Tests automatisés : mobile seulement**, `cd mobile && npm test` (file hors ligne, changement de compte, interrupteur des offres — `mobile/tests/`, n°29) ; aucun sur le web. La vérification minimale avant de conclure : `npx tsc --noEmit` dans la surface touchée (propre des deux côtés au 2026-08-14) + `npm run lint`.

- ⚠ **`web/` : `npm run lint` ne s'exécute pas** (`sh: eslint: command not found`, code 127) — `eslint` n'est pas dans `web/package.json` et il n'y a aucune config ESLint. Constaté au 14/10 ; seuls `tsc` et `npm run build` vérifient le web.
- **`mobile/` : `tsc` s'appuie sur `.expo/types/router.d.ts`** (non versionné, généré par `expo start` avec `typedRoutes`). Après l'ajout d'une route (ex. `app/events/*`, `app/(tabs)/events`), un fichier périmé fait échouer `tsc` (TS2345 sur `router.push`) : le régénérer par un bref `npx expo start`. Les plans de test sont **manuels** : `docs/goals-test-plan.md`, `web/MEMBER_CARE_TEST_PLAN.md`.

---

## Conventions

- **i18n obligatoire** : aucune chaîne visible en dur. Toute clé ajoutée l'est dans `fr.json` **et** `en.json` de la surface concernée (`web/src/i18n/locales/`, `mobile/utils/i18n/locales/`). Les deux arbres sont **indépendants** — une clé web n'existe pas côté mobile.
- **Langue** : `me.language` (`'FR'|'EN'`) n'est appliquée **que si** l'utilisateur n'a pas encore choisi explicitement dans l'app (`applyUserLanguage` web / `applyAccountLanguage` mobile). Ne pas écraser un choix explicite.
- **Données serveur** : react-query côté web (`useQuery`/`useMutation` + `invalidateQueries`). Côté mobile, pas de react-query : `useState` + `useFocusEffect` (cf. `hooks/useGoalsData.ts`) — suivre le pattern local plutôt que d'introduire une seconde approche.
- **Types API = miroirs des DTO backend**, annotés `Mirrors com.excellence.back.…`. Garder le commentaire à jour en même temps que le champ.
- **Erreurs axios** : message utile dans `err.response.data.message` (helper `errMsg` dans les pages). Les 422 métier portent un code à traiter explicitement (`USERNAME_ALREADY_EXISTS`, `PHONE_ALREADY_EXISTS`, `USER_LEADS_ORPHAN_NODES`, `SUPER_ADMIN_SELF_DELETE`).
- **Style web** : tokens CSS de `theme/styles.css` (`var(--green-800)`, `var(--ink-500)`, `var(--font-serif)`…) en `style={{}}` inline ou classes existantes ; pas de framework utilitaire.
- **Style mobile** : `StyleSheet.create` + tokens de `theme/` (`colors.moss`, `colors.parchment`, `radii.md`, `fonts.sans`). La palette est **identique** à celle du web et de `shephr-webapp` — ne pas introduire de couleur en dur.
- **Imports mobile** : imports internes en `@/` (alias tsconfig `"@/*": ["./*"]`, résolu nativement par Metro depuis le SDK 50 — aucune config babel/metro) ; plus aucun chemin relatif `./` ou `../` (JP 14/10).
- **Commentaires** : le code porte beaucoup de commentaires de **décision** (« RDG 25/07 », « JP 31/07 », « Lot 3.5 », « Chantier B », « RG-06 »). Ils sont la mémoire produit du projet : les conserver et en ajouter au même format lorsqu'une règle métier est encodée.

---

## Règles métier de référence (Goals)

- **RG-08** — engagement effectif d'un niveau = `MAX(agrégat des enfants, meilleure foi du niveau)` ; la source affichée est `AGGREGATE` ou `FAITH`.
- **RG-11** — un `progress` reste éditable/supprimable **24 h**, par son créateur seulement.
- **Verrouillage** — après `submit`, les pledges passent `locked = true` ; le déverrouillage est réservé aux niveaux autorisés (`/units/{id}/unlock`, `/member/{id}/unlock`).
- **Annualisation** — un `Goal` expose `currentYear`, `openYears` (droit d'écriture) et `visibleYears` (affichage) ; toutes les vues acceptent `?year=` (helper `yq()`).
- **Anti-spam** — un rappel à un dirigeant non soumis est bloqué 24 h côté backend.
- **Server-driven** — `editable` / `editableUntil` sur `PledgeResponse` : ne pas recalculer la fenêtre d'édition côté client, l'afficher.

---

## Points d'attention

> Les points 11 à 29 (modules et lots) ne sont ici qu'**en résumé**. Le détail complet — décisions datées, routes, codes d'erreur, écarts, questions ouvertes — est dans `docs/claude/NN-*.md` : **le lire avant de toucher au sujet**, et y porter les mises à jour (ne pas regonfler ce fichier, limite de 150 000 caractères ; ne pas l'importer par `@`, il serait chargé à chaque session).

1. **`authApi.ts` est dupliqué entre `web/` et `mobile/`, et les deux copies ont divergé.** Exemple concret : `canManageStructure` vaut `COORDINATEUR ou SENIOR` côté web, mais `tout manager (rang ≥ DIRIGEANT_UNITE)` côté mobile. Avant de « corriger » l'une, vérifier laquelle correspond au backend (`requireCanManage*`) — et porter le changement des deux côtés en le notant.

2. **`mobile/constants/features.ts` n'est importé nulle part** — c'est du code mort. Le masquage des Dons sur mobile vient en réalité du serveur (`hasDonations` ← `/api/me/accessible-modules`). Ne pas s'appuyer sur ce fichier ; côté web au contraire, `config/features.ts` est bien actif.

3. **`web/src/pages/Goals.tsx` fait ~2800 lignes** (23 sous-composants dans un seul fichier : formulaires, blocs d'agrégat, drill nation→région→ville→assemblée, carte, deadlines). Toute intervention doit rester **locale** au sous-composant concerné ; ne pas entreprendre de découpage opportuniste sans demande explicite.

4. **Le mobile tape la production par défaut** (`app.json` › `extra.API_URL`). Voir « URL de l'API » ci-dessus avant tout test local.

5. **Aucune interception de 401 côté mobile** (contrairement au web) : un token expiré produit des erreurs par appel, sans redirection automatique vers le login. Depuis le lot E6 (14/10, RG-ACT-08), la **restauration de session** ne retire le jeton que sur un vrai refus (401 / 403) : sans réseau ou sur une panne serveur, `AuthContext` repart du dernier profil et des derniers modules connus (`services/sessionCache.ts`, liés au compte **et** au jeton) et revalide au retour du réseau / du premier plan. Un `apiClient` appelé avec un en-tête `Authorization` explicite le garde (file EVENTS, `pushApi.supprimerAppareil`) : ne pas « simplifier » l'intercepteur.

6. **`mobile/docs/architecture.md` est daté** : il décrit l'app à l'époque « module donation » (tabs, endpoints, « web companion à décider »). Les tabs Goals / Care, l'organigramme, les demandes et l'onboarding n'y figurent pas. Utiliser le présent fichier comme référence ; corriger ce doc si on y touche.

7. **`web/MEMBER-CARE-RESTE-A-FAIRE-20260629-1713.md`** liste un reste-à-faire précis (suppression de fiche, etc.) **et** un hors-périmètre explicitement décidé (config de fréquence, export CSV) — vérifier avant d'implémenter une fonctionnalité Member Care « manquante » : elle peut avoir été refusée.

8. **Les endpoints org existent sous deux préfixes** côté backend : `/api/church/admin/**` (utilisé ici) et `/api/org/admin/**` (utilisé par `shephr-webapp`). Même contrôleur, mêmes contrats. Ne pas « unifier » un frontend sans regarder l'autre.

9. **Lectures ouvertes, écritures gardées** : les endpoints de structure sont lisibles par tout membre du ministère ; seules les écritures sont contrôlées (le backend renvoie 403). Le gating front sert à ne pas afficher de boutons inutiles — il ne remplace pas la garde serveur, et ne doit pas être « assoupli » pour contourner un 403.

10. **`web/src/services/authApi.ts` conserve un type legacy `UserRole = 'MEMBER'|'LEADER'|'ADMIN'`** (et `LeaderLevel`) hérité de l'ancien modèle. Son commentaire dit « still used by adminApi/Users page » — c'est faux aujourd'hui : plus aucune référence dans `web/src`. Code mort, à ne pas réutiliser.

11. **Vie d'assemblée (module `ASSEMBLY`, gratuit)** : réunions, comptes rendus (CR), modules d'enseignement, avancement. **Lecture** = l'assemblée gratuite du compte + les assemblées de sa chaîne avec Caleb (la géographie ne donne **aucun** CR) ; **écriture** = `DIRIGEANT_UNITE` de l'assemblée (`canWrite`, calculé par le serveur) **et** (assemblée gratuite **ou** Caleb). ⚠ Le texte copiable du CR est produit par **deux copies** de `utils/meetingReport.ts` (web / mobile) qui doivent rendre le même texte au caractère près. Personnes sans l'application, notes, sujets de prière : n°27. → `docs/claude/11-vie-assemblee.md`

12. **Member Care = accès par chaîne de superviseurs, jamais par la géographie.** Une fiche = un compte `MEMBRE` rattaché, adressée par `userId` (ni création, ni suppression, ni export). Lecture : `DIRIGEANT_UNITE` sur son assemblée gratuite, + assemblées dirigées de sa chaîne avec Caleb, superAdmin en lecture ; LEADER, SECRETARIAT et la géographie ne voient **aucune** fiche. Hors droit : 403 `HIERARCHIE_SUIVI` → verrou Caleb, jamais un toast. Aucune fiche pour une personne sans l'application. → `docs/claude/12-member-care.md`

13. **Évènements & recensement (module `EVENTS`, gratuit)** : un seul objet `Event` (`PLANNED → DONE | CANCELLED`), action d'évangélisation = type `evangelism = true`, rattachement à **un** nœud. Lecture = géographie + assemblée principale ; un simple membre ne lit **que** son assemblée (D-EVT-14, vue dédiée `/my-actions`). ⚠ Les droits viennent **du serveur** (`canDeclare` / `canPlan` / `canEdit` / `canFlag`), jamais recalculés ; `clientId` UUID tiré une fois par saisie ; `guests ≤ participants`. Hors ligne (mobile) : toutes les écritures par la file générique du socle (n°29, OFF-2). Ventilation par assemblée d'une ville = `EVENEMENTS_SUIVI` (Néhémie) → verrou. Types dupliqués web / mobile / `shephr-webapp`. → `docs/claude/13-evenements.md`

14. **Documents & liseuse (module `DOCUMENTS`, gratuit)** : PDF seuls, partagés par un lien unique `/d/{slug}` — les fronts ne composent **jamais** ce lien (`shareUrl` du serveur). Aperçu = second PDF ; PDF complet jamais pour un anonyme ni un compte non rattaché, complet pour un compte connecté et rattaché sur l'app **et** le web (D-WEB-04). ⚠ `/api/public/documents/**` ignore un jeton invalide (jamais 401) : ne pas « corriger » (l'intercepteur 401 du web purgerait la session). `downloadable` vrai par défaut, n'ouvre aucun accès. Placeholders de domaine (`www.shephr.org`…) à changer ensemble. Types dupliqués sur trois surfaces. → `docs/claude/14-documents.md`

15. **Étude de l'assemblée — « Le Message de Bertoua » (module `STUDY`, gratuit)** : questionnaire en réunion, séance indépendante du CR (cycle `REPONSES_OUVERTES → CORRECTION → TERMINEE`). Garde web **unique** `utils/studyAccess.useStudyAccess` (flag + `isAttachedAccount`), menu / tuile si `/study/catalog` non vide. ⚠ Notes calculées par le serveur ; copie lisible par son auteur et les `DIRIGEANT_UNITE` seulement ; un membre ne voit que **sa** note ; une `PERSONNELLE` ne s'affiche jamais pendant l'échange des téléphones — ne pas « simplifier ». Suivi au-dessus de l'assemblée = `ETUDE_SUIVI` par ville (n°17) ; pilotage hors assemblée gratuite = Caleb (n°24, `canPilot` du serveur) ; séances historiques : n°28 ; hors ligne (mobile) : n°29. Types dupliqués web / mobile / `shephr-webapp`. → `docs/claude/15-etude-bertoua.md`

16. **Abonnements payants (Stripe)** : **paiement ≠ accès** (D-ABO-01) — sauf les plans, dont le droit reste calculé par le serveur. Prix et codes promo calculés par le serveur : n'afficher que les centimes reçus. Le payeur seul voit ses abonnements et factures ; statut issu des seuls webhooks ; URL de retour Stripe composées par le serveur ; noms de fichiers PDF / CSV composés par les fronts. **Mobile = aucun montant** ni appel `checkout` / `portal` / `preview` / `redeem` (seule exception : boutons d'année offerte sans prix, n°26). Types dupliqués sur trois surfaces. → `docs/claude/16-abonnements-stripe.md`

17. **Offre Néhémie (`EGLISE_VILLE`) — droit de ville, axe géographique** : codes `ETUDE_SUIVI`, `JOURNAL`, `EVENEMENTS_SUIVI` (`DOCUMENTS_PUBLICATION` ne garde rien : n'y brancher aucune garde sans décision de JP). Souscrit par `DIRIGEANT` / `SENIOR` / `COORDINATEUR` seulement (`canSubscribe` du serveur). 403 enrichi `MODULE_ACCESS_DENIED details { moduleCode, nodeId, canSubscribe }`, lu par `moduleAccessDenied` / `studyCityAccessDenied` → verrou à la place du contenu (gabarit flou **fictif**), jamais un toast. Web = surface de paiement (`/study/city`, `LockedFeature`) ; mobile = lecture seule, `entitlementsApi` mobile **sans** `PlanOffer` / `plans` — ne pas les « compléter ». → `docs/claude/17-nehemie-eglise-ville.md`

18. **Offre Caleb (`HIERARCHIE_SUIVI`) — droit personnel, axe chaîne.** ⚠ Deux axes à ne **jamais** confondre : géographique (nation → assemblée, Néhémie) et chaîne `supervisor_id` (Caleb) ; dire explicitement quel axe calcule un périmètre. L'abonnement d'un N+1 n'ouvre rien à ses N-1 ; un accord `sub_subscription` ne vaut que de portée MINISTRY **et** « Accord CMCI ». 403 → `hierarchyAccessDenied(err)` → verrou, jamais un toast. Souscription : rôle manager seulement (403 `NOT_LEADER`). Web `HierarchyLife.tsx` / `HierarchyLockedFeature` ; mobile `FeatureLock` sans prix. → `docs/claude/18-caleb-hierarchie.md`

19. **Lot « Offres » : socle gratuit, assemblée gratuite, Caleb / Néhémie, vouchers, `/offres`.** `ASSEMBLY`, `EVENTS`, `DOCUMENTS`, `MEMBER_CARE` gratuits et désactivables par ministère ; **assemblée gratuite** = `freeAssemblyId` (la plus ancienne dirigée, sinon `goalUnitId`), **une seule**. Vouchers saisis sur le web seulement. `/offres` publique (cartes, prix du serveur, bloc « Payer »). Mobile : aucun écran Offres, verrous neutres « En savoir plus » → `constants/links.offersUrl`. ⚠ Ne publier aucun build mobile avant la mise en ligne de `/offres`. → `docs/claude/19-offres-caleb-nehemie.md`

20. **Hiérarchie en 3 sous-pages (lot « HIE », axe chaîne)** : « But quinquennal » et « Mon leadership » gratuites, « Vie de mon leadership » Caleb (un seul verrou). Désignation descendante = demande validée par le désigné (valider remplace le superviseur). ⚠ Les `NotificationGate` ne font **jamais** `POST /read` pour la source `SUPERVISION_REQUEST` ; les transitions verrouillent les comptes (`FOR UPDATE`) — ne pas simplifier. Évènements de la chaîne : `/events/hierarchy/stats`. → `docs/claude/20-hierarchie-3-pages.md`

21. **Paiement carte / Mobile Money et connexion facilitée (lot « PAY »)** : payer exige d'être connecté, seul un compte `canSubscribe` (serveur) voit carte et Mobile Money ; un abonnement Néhémie = une ville. Jeton de passage app → web **toujours** dans le fragment `#handoff=`, jamais en query ni dans un journal. Mobile Money = lien `wa.me` (`utils/mobileMoney.ts`), masqué sans numéro configuré. Côté serveur, `User#contactEmail()` est le seul point de décision de l'adresse d'envoi. Le mobile n'a toujours ni prix, ni bouton de paiement, ni champ de code. → `docs/claude/21-offres-paiement-pay.md`

22. **Lot « MKT »** : `/offres` marketing (n°19), Caleb annuel (n°18), liaison Google / Apple sur adresse non prouvée confirmée par code (`LinkConfirmModal`, `challengeId` en mémoire seulement — voir « Authentification »). → `docs/claude/22-offres-marketing-mkt.md`

23. **Paiement en dollars (lot « CUR »)** : devises `EUR | USD`, prix USD **fixes** saisis au back-office, jamais de conversion ; un Customer Stripe par (payeur, devise) ; l'abonnement fige sa devise. Web `utils/currency.ts` + `CurrencyToggle`. Mobile : aucun changement. Vouchers, activation manuelle, Mobile Money : EUR / FCFA inchangés. → `docs/claude/23-devises-usd.md`

24. **Bertoua une assemblée à la fois, expirations (lot « BER »)** : sélecteur d'assemblée pour un dirigeant de plusieurs assemblées ; **piloter** n'est gratuit que sur l'assemblée gratuite du dirigeant, ailleurs Caleb (droit par dirigeant, `canPilot` du serveur) ; onglet « Expirent bientôt » du back-office ; rappel email J-7 (n°17). → `docs/claude/24-bertoua-expirations.md`

25. **Configuration par pays, offre Josué, espace sans assemblée (lot « conf-pays »)** : thème du pays en base + logos intégrés, seules les couleurs changent ; pays du compte décidé **par le serveur** ; `brandingPalette.ts` recopié à l'identique ×3. ⚠ Mobile : `index.ts` appelle `bootBranding()` **puis** `require('expo-router/entry')` — ne jamais remettre `expo-router/entry` en `main`, ne rien importer d'écran dans `theme/branding.ts` ; plus aucune couleur de marque en dur (`colors.*` / variable CSS). Aussi : consentement au rattachement, évènements ouverts + inscriptions, « Personnes à suivre » (axe géographique), offre Josué (personnelle **et** géographique, coordinateur seulement). → `docs/claude/25-configuration-pays.md`

26. **Année offerte (lot « ESS »)** : un clic, un an, source `ESSAI` (règles d'un MANUEL, sans prix ni facture) ; Caleb une fois par compte, Néhémie une fois par ville ; `trialAvailable` calculé **par le serveur seul**. `PlanTrialButton` est la **seule** exception mobile à « aucun bouton d'offre » — ne pas le retirer comme une violation de D-ABO-13. ⚠ Josué **reporté** après la fusion de `feat/conf-pays` (points « [J] ») : ne rien recréer à la main avant. → `docs/claude/26-essai-1-an.md`

27. **Journal d'assemblée : personnes sans l'application, notes, sujets de prière (lot « JRN »)** : fiches `asm_assembly_guest` avec instantané dans chaque CR, comptées dans `attendeeCount` & co. ; sujets de prière **confidentiels** (`prayerTopicsVisible` du serveur ; jamais dans les résumés, journaux ni le texte copiable). ⚠ Au PATCH d'un CR, `guestIds` / `notes` / `prayerTopics` absents = inchangés ; ne jamais envoyer `prayerTopics` quand le serveur ne l'a pas rendu visible. Une personne avec une présence ou une copie d'étude s'archive, ne se supprime pas. → `docs/claude/27-journal-sans-app.md`

28. **Bertoua : saisie de l'historique et personnes sans l'application (lot « HIS »)** : séance historique créée `TERMINEE` (`historical = true`, copies `PAPIER`), écriture de **pilotage** (Caleb hors assemblée gratuite) ; jamais de rattrapage, de report ni de suggestion de chapitre du CR (`!historical`). Copies des personnes sans l'application visibles des seuls `DIRIGEANT_UNITE`, jamais comptées au-dessus de l'assemblée. Date du lot non pré-remplie et obligatoire ; même validation de note web (`parsePts`) et mobile (`parseScore`). → `docs/claude/28-bertoua-historique.md`

29. **Hors ligne total, mobile seul (OFF-0 socle, OFF-1 Bertoua, OFF-2..5 Évènements · Vie d'assemblée · Objectifs · Member Care · Enseignement · Documents — JP 07/12 ; D-HL-nn / RG-HL-nn, jamais « D-OFF »)** : local d'abord (aucun écran de ces modules n'attend le réseau) ; toute écriture va dans le **magasin local du lot** puis dans **une** file (`services/offline/outbox`, idempotente par `clientId`, jeton épinglé) qui envoie **avant** de télécharger ; bandeau global et écran `/sync` (« Non synchronisé » = refus avec raison, jamais de perte silencieuse) ; tout est rangé par compte. ⚠ Aucun build mobile avant le backend en production (Liquibase `11-study-offline`, `assembly/12-offline-client-ids`, `goals/13-progress-client-id`) ; ne pas retirer le vidage JPA par élément (OSIV) ; une tâche au compte pas encore connu lève sans rien retirer, et l'orchestrateur ne la compte pas comme une coupure (avenant A2). Le socle ne change que par avenant daté (contrats 02 / 04 / 06). **OFF-6 (JP 08/12)** : pilotage hors ligne (ressources `lead.*`, jamais `goals.*` ; verrous Caleb / Néhémie mémorisés dans `lead.locks`, jamais levés par le cache) ; **budget de stockage adaptatif** (confort = PDF lus, chapitres, détails consultés, évincé dans cet ordre selon l'espace libre : < 500 Mo plus de préchargement, < 150 Mo tout le confort retiré ; essentiel jamais touché) ; carte « Stockage » dans `/sync` ; **PDF lus gardés comme avant**, sans préchargement. **Lot Yaoundé (JP 29/12)** : un autre compte qui se connecte ne supprime plus les saisies en attente du précédent (caches seulement) ; refus `ASSEMBLY_CLOSED_ON_DATE` / droit perdu gardés sans limite de temps ; offres coupées (`services/offersSwitch`) = verrous gardés **ignorés, pas effacés** ; connexion par `prenom.nom` et mot de passe provisoire à changer ; aucune administration dans l'app. → `docs/claude/29-hors-ligne.md`

30. **Organisation de l'église dans la ville (Yaoundé, JP 29/12), web** : contrat `cmfipraise-backend/docs/shephr/29_12_2026/02_Contrat_Organisation_Yaounde.md`. **Dirigeants (JP 29/12)** : `AppointMemberDialog` (web) / `AppointLeaderSheet` (mobile, réseau requis) — un dirigeant (`unit.canWrite` / `actions.appointMembers`) nomme un membre de son assemblée ; rejoindre comme dirigeant **s'ajoute**, ne remplace pas ; `routeAfterLogin` (web et mobile) envoie un `MEMBRE` sans assemblée sur `/join`.
    - **Offres** : `utils/offers.ts` (`useOffersEnabled()`) est le **seul** point de lecture de l'interrupteur `offersEnabled` (`/api/app/contact`, `/me`). Coupé (défaut) : aucun verrou, essai, prix, bouton ni message de remplacement, `/offres` et « Mes abonnements » redirigent. Tout nouvel élément d'offre doit passer par lui. Un module désactivé ou exclu reste fermé.
    - **`/organisation`** : visible par un administrateur délégué (`me.delegations`), un superAdmin (toutes les villes), ou un lecteur d'une ville qui a une équipe, un centre ou un quartier (`utils/organisationAccess.ts`) ; une ville sans rien (Paris) ne voit aucune entrée. Les boutons suivent `capabilities`, `actions` et `canAdminister` **du serveur**, jamais le rôle.
    - **Délégué simple `MEMBRE`** : `AppShell` ne lui ouvre que `/organisation`, `/settings` et `/contact` ; menu réduit et lien « Mon espace membre ».
    - **Comptes** : le mot de passe provisoire n'existe que dans l'état de `CredentialsModal` (hors react-query et stockage ; ni Échap ni clic extérieur ne ferment). Ne jamais le journaliser ni le mettre en cache.
    - **Connexion** : identifiant **ou** e-mail ; 422 `PASSWORD_CHANGE_REQUIRED` → `FirstPasswordChange` (`POST /api/auth/password/first-change`), sans session avant le changement.
    - **`Structure › Assemblées`** : l'interrupteur « Statut » suit `actions` du serveur et n'est envoyé que s'il change ; supprimer = superAdmin, sinon fermer.

31. **Retour de Rhoda (JP 30/12)** : contrat `cmfipraise-backend/docs/shephr/30_12_2026/02_Contrat_Retour_Rhoda.md` (§13 = écarts).
    - **Anglais visible** : « house church » (jamais « assembly »), « Locality » (niveau ZONE), « City » (ville), « is not listed ». Clés, code et français inchangés ; un test mobile (`tests/rhoda.test.js`) contrôle `en.json`.
    - **Noms de pays** : toujours par `countryDisplayName` (`utils/countries.ts`, web et mobile ; `src/lib/countries.ts` au back-office) — les trois copies suivent la même règle, les modifier **ensemble**.
    - **Dons (mobile)** : mode de paiement, sujets de prière (détail seulement, jamais en stockage local), don d'un invité (`leader/guest.tsx`, trésorier affecté). La carte « Envoyer un rappel » est retirée à dessein.
    - **Gift Aid** (`GiftAidModal`, `giftAidApi.ts`) : texte légal **du serveur**, jamais dans les fichiers de langue ; case jamais précochée ; envoyer `textVersion` et `charityName` du texte affiché. Un refus ne bloque jamais le don.
    - **Exports de dons** : passer par `services/exportFiles.ts` (dossier purgé avant export, à la déconnexion, au démarrage) — ils portent des noms et des adresses.

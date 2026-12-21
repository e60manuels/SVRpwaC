# SVRpwaC - Project Context (bottom-sheet variant)

Dit bestand is de werkcontext voor de AI-assistent (opencode) in deze repo. Lees dit vóór je wijzigingen doet. Zie ook `README.md` (mensgerichte docs) en de AGENTS.md van de hoofd-repo `SVRpwa/` (de originele app op de svr.nl-schraapachterkant).

## Project Overview

**SVRpwaC** is de **experimentele variant** van `SVRpwaB`, met als hoofddoel een **mobiel bottom sheet** (Komoot/Google Maps-stijl) voor de kaart/lijst-weergave. De map zelf blijft op mobiel altijd zichtbaar; de lijst zit in een sheet met drie snap-punten (peek/half/vol).

**Varianten en branches**
- **Alle varianten zijn voorbeeld-apps voor het SVR-bestuur, geen productie.**
- `SVRpwaB` (repo `SVRpwa-backend`, huidige versie van het bestuur) — als referentie/vergelijking met C gebruiken, maar **nooit** haar remote aanraken of pushen.
- `SVRpwaC` (repo `e60manuels/SVRpwaC`): werkbranch = **`main`**; GitHub Pages bouwt van `main / (root)` (https://e60manuels.github.io/SVRpwaC/). `detail-sheet` en `feature/mobile-bottom-sheet` zijn oudere/backup-branches (niet meer deployen). De oude UI van `feature/mobile-bottom-sheet` wordt nu onderhouden als de aparte repo SVRpwaNF (`e60manuels/SVRpwaNF`, branch `main`).
- Eigen versiereeks `1.7.x` (B: `1.6.x`, hoofd-app `0.2.x`), eigen cache-prefix (`svr-pwa-c` i.p.v. `svr-pwa-b`) en eigen localStorage-namespace (`svrc_*` i.p.v. `svr_*`), zodat C en B naast elkaar op dezelfde origin kunnen draaien zonder clash.

**Belangrijk onderscheid met `SVRpwaB`:**
- **Data komt live uit de API** (`GET /api/objects`, `GET /api/objects/{objectId}`, `GET /api/filter-data`, `GET /api/map-objects`) — er is **géén** `data/campings.json`.
- **Desktop blijft ongewijzigd**: split-screen kaart 60% / lijst 40%, popup bij marker-tap. Sheet alleen op mobiel (`!isDesktopView()`).

## Status (bijgewerkt t/m v1.7.208 thumbnails + vaste tegelhoogtes, Worker d1f4006f gedeployed)

- **Thumbnails (v1.7.208, in één commit met tools):** tegel toont optioneel een foto (240px WebP uit R2, CSS-crop), instelling `svrc_show_thumbnails` standaard **UIT**, toggle in het hamburger-menu ("Foto's in tegels: aan/uit"), geen re-render/scroll-reset bij togglen. Details: zie sectie Thumbnails hieronder.
- **Vaste tegelhoogtes half-state:** ON **128px**, OFF **94px** (zie Tegel-layout). Worker (`svr-backend`, commit `256173c`) gedeployed naar productie als versie `d1f4006f-7426-4a56-ad89-da6a6f548f39` (rollback: `npx wrangler rollback 67431e18-0a4d-43c9-99cd-7b1d4aae7e47`).
- Filters (v1.7.108): opties uit `/api/filter-data`, indeling hard-coded (`POPULAR_FACILITIES`/`FACILITY_GROUPS`, incl. `Camping hele jaar geopend`); onbekende API-namen krijgen automatisch subgroep `Overige faciliteiten`.
- `renderResults` bouwt eerste tegel + titel/kaartfit synchroon, rest gebatched via rAF (~12ms-slices, v1.7.104); nieuwe render stopt lopende bouw (`window.__renderResultsId`).
- Sheet staat bij nieuwe resultaten altijd op `half` met eerste tegel geselecteerd (v1.7.69, leeg = `peek`); `SHEET_STATIC = true` forceert `half` op mobiel (v1.7.88, dynamische snapcode blijft aanwezig).
- Filteren/wissen/chip-verwijderen houdt de zoekopdracht aan (niet terugdraaien).
- `/api/filter-data` wordt pas bij eerste openen van filterpaneel geladen, 24u cache in `svrc_filter_data_cache` (v1.7.73; scheelt ~27k D1 rows_read per start).
- Balk-titel toont relevantie (`relevantCampingLabel`, stralen 15/25/50/100km); landfilter zonder plaatsnaam toont `<aantal> campings in <land>` en fittet op alle resultaten (v1.7.93/94; API neemt comma-gescheiden `country=` als unie, negeert geo zodra `country` mee komt).
- Balkhoogte = headerhoogte − navigatiebalk (44–74px, `syncPeekHeight`, v1.7.43); `--sheet-peek`/`--sheet-half` altijd px (JS doet parseFloat).
- Android-back: eerste druk sluit het sheet naar de balk; paneel-back (detail/filter/fav) loopt via popstate (zie UI-architectuur); zoekopdracht pusht `__svrSearch`-entry zodat back geen reload triggert. Mobiele `#scroll_top_btn` verwijderd (v1.7.109).
- **Niet doorgezet:** Fase 4 (lijst filteren op zichtbaar kaartgebied bij `moveend`, v1.7.14 gebouwd / v1.7.15 verwijderd — aantal in balk onverklaarbaar). Eventueel later met duidelijker label ("campings in beeld") of eigen knop.
- **Ongetest gebleven:** scrollsoepelheid lange lijsten op echt toestel, kaartverspringing bij sheet-openen, iPhone safe-edges. (Campingnaam-zoek mobiel is sinds v1.7.41 opgelost via `mobileSelect`.)

## UI-architectuur (mobiel)

- **Floating sheets** voor detail, Favorieten en Filter: `#mobile-detail-sheet`, `#mobile-favorites-sheet`, `#mobile-filter-sheet` delen `.mobile-float-sheet` (gele rand, géén backdrop) en één footer-regel `.mobile-float-sheet .mfs-footer .action-btn`.
- **Detail-sheet:** tegel-header + scrollbare body + footer; alleen full-height (`vh - header - 8 - 12 - safe-area`), grow-from-tile animatie (clip-path + transform, WAAPI), swipe-down via header/content (`scrollTop<=2`), back-pijl `handleDetailBack()`. Geen map-pan na openen (sheet bedekt de kaart).
- **Open nooit de oude fullscreen overlays op mobiel** (`#svr-detail-overlay`, `#svr-filter-overlay`, `#svr-favorites-overlay` blijven desktop-bestaan); mobiel altijd via `mobileDetailFloat` / `mobileFilterFloat` / favorites-float.
- **History/popstate:** filter en favorieten stapelen **niet** — bij openen terwijl de andere open is: `replaceState` i.p.v. `pushState` (stack blijft map→filter resp. map→fav, v1.7.135). Sluiten: visueel verbergen + `history.back()`; popstate doet het echte verbergen (`hide*Overlay` alleen `classList.remove('open')` + inline stijlen wissen + `syncSharedBackdrop()`). `mobileDetailFloat`/`mobileFilterFloat` sluiten met `silentHistory` als de history-entry al weg is. Backdrop = gedeeld, één cleanup-punt `syncSharedBackdrop()`; geen backdrop bij detail-sheet en niet in half-state (`BACKDROP_SNAPS = ['vol']`).

## Tegel-layout (half-state, `#sheet-list` alleen)

- **Vaste hoogtes:** thumbnails AAN **128px**, UIT **94px**; `--sheet-half` = 12 (list padding-top) + tegel + 12 slack (+ iOS safe-area) = **152 / 118px**. CSS-vars op `:root`: `--tile-h-on/off`; `--sheet-half` wordt via `html.show-thumbnails` / `html:not(.show-thumbnails)` geschakeld (klasse op `<html>` én `<body>`; JS leest de var met parseFloat, dus altijd px-waarde, nooit `calc()` in de var). `fitHalfToCard` schrijft géén inline `--sheet-half` meer (anders overschrijft hij de CSS-mode-switch); `measureHalfHeight` leest de actieve tegel-var.
- Iconstack (`.map-actions-stack`) volgt `--sheet-half` en staat dus per mode statisch boven de tegel; binnen een mode beweegt hij niet bij pagineren.
- Naam max 2 regels met ellipsis (in ON verticaal gecentreerd naast de thumb; alleen 3 namen van 1.103 verliezen staart op 360px-ON, volledige naam staat in detail). Plaats+afstand één regel onder name/thumb, volle breedte: plaats links (truncateert eerst), afstand rechts (`9,8 km`, komma-decimaal), 4px gap boven / 5px padding onder in ON. Gele outline/driehoeken (incl. top-caret swipe-up), horizontale paging en gele pin ongewijzigd. Desktop-lijst, Favorieten-tegels, detail/filter/favorites-sheets: onaangeroerd (CSS strikt `body.sheet-half #sheet-list`).

## Thumbnails

- Instelling: `localStorage['svrc_show_thumbnails']` (`'1'`/`'0'`), default **OFF**; toggle in hamburger-menu; alleen body/html-class wisselen — geen re-render, geen scroll-reset, tegel/sheet-half/iconstack volgen de mode direct via CSS.
- Opslag in R2: **`thumbs/{camping_id}/{base}-thumb.webp`** (apart prefix, nooit naast originelen), 240px breed (aspect behouden, geen pre-crop), WebP, crop via CSS (`object-fit: cover`). Genereren: `tools/generate_thumbs.py`, uploaden: `tools/upload_thumbs.py` (idempotent, alleen onder `thumbs/`, telt objecten buiten `thumbs/` vóór/na). **Credentials uitsluitend via env-vars `SVR_R2_ENDPOINT`, `SVR_R2_ACCESS_KEY_ID`, `SVR_R2_SECRET_KEY` — nooit in bestanden/commit-logs.** Output `tools/thumbs-out/` is gitignored.
- Worker (`svr-backend`): `GET /api/images/{id}/{file}?size=thumb` serveert de thumb, fallback naar origineel als null; zonder `?size` byte-identiek gedrag. `/api/map-objects` geeft `properties.first_image` mee (`json_extract(images,'$[0]')`, null bij geen foto) — additief, bestaande velden ongewijzigd. Gedeployed: versie `d1f4006f-7426-4a56-ad89-da6a6f548f39`; vorige versie `67431e18-0a4d-43c9-99cd-7b1d4aae7e47` (rollback: `npx wrangler rollback <versie-id>`).
- Box 121×68px rechts in de tegel (ON-mode grid). **Placeholder = SVR-logo** (`icons/logo-svr-DolVLS-h.svg`, precached) op lichte achtergrond, `object-fit: contain` + padding — alleen in ON-mode, ook bij geen foto (de 9), laden en fout. Layout verandert nooit door een missende/mislukte foto (geen box-verwijdering meer). OFF-mode: géén logo, geen placeholder, tekst volle breedte.
- Bron: `/api/map-objects` → `properties.first_image`; `/api/objects`-tegels → `images[0]`-fallback. Thumbnails (via `/api/*`) **nooit** in Cache Storage — `/api/*` blijft network-only in de SW.

## Testen op de telefoon + lokale workflow

Telefoon en pc delen campings-wifi met client-isolatie: IP-adres van pc werkt **niet**; usb-tunnel via adb is nodig.

```powershell
cd "C:\Users\emanu\AndroidStudioProjects\SVRpwaC"
python -m http.server 8001 --bind 0.0.0.0   # 0.0.0.0 nodig (niet --bind localhost), venster open laten
adb reverse tcp:8001 tcp:8001               # na elke USB-reconnect herhalen
adb forward tcp:9222 localabstract:chrome_devtools_remote
```
Telefoon: `http://localhost:8001/`. USB-debugging eenmalig aanzetten; check met `adb devices` (`device`, niet `unauthorized`). Valkuilen: tweede python-proces op 8001 (check `(Get-NetTCPConnection -State Listen -LocalPort 8001)`), serverproces-risico bij opschonen (beide onder `python.exe`).

**Tegen lokale Worker testen (aanbevolen):** in `svr-backend` `npx wrangler dev --remote --port 8787`, tunnel `adb reverse tcp:8787 tcp:8787`, en op de telefoon `localStorage['svrc_api_base']='http://localhost:8787'` zetten (geldt alleen op localhost-hosts, zie `resolveApiBase()` in `js/config.js`). Terug naar productie: key verwijderen + reload. Nooit per ongeluk productie-D1 raken vanaf localhost zonder deze key bewust te zetten.

**Na een wijziging:** versiebumpen is verplicht (zie Versioning). Nieuwe versie controleren via help-overlay (`v1.7.x`, rechtsonder). Toont telefoon nog oud: sitegegevens wissen voor `localhost:8001` (Chrome ⋮ → Site-instellingen → Gegevens wissen) — verwijdert SW. **Na branch-switch altijd sitegegevens wissen + hard reload**, anders serveert oude SW/app-cache de vorige (floating/non-floating) staat.

**Zonder telefoon:** desktop Chrome DevTools (F12, Ctrl+Shift+M, Pixel/iPhone-preset). Breed+liggend = `isDesktopView()` → geen mobiel sheet.

### Architectuur
- Statische PWA, geen build-stap, vanilla JS (jQuery deels); Leaflet 1.9.4 + markercluster, `crossOrigin:true` op tileLayer.
- Backend (shared Worker): `https://svr-backend.e60-manuels.workers.dev` — deployed o.a. thumb-route + `first_image` (zie Thumbnails).
- Desktop: `isDesktopView()` = breedte ≥1024 én liggend; split-screen kaart 60% / lijst 40%, popup bij marker-tap. Mobiel: kaart altijd zichtbaar, lijst in bottom sheet `#mobile-sheet/#sheet-list` + floating sheets (zie UI-architectuur).
- Shared origin `e60manuels.github.io`: B en C delen origin → prefix `svr-pwa-c-*` vs `svr-pwa-b-*`, LS-namespace `svrc_*`.
- Z-index mobiel: header 1000, acties 2000, sheet 900, backdrop 850, overlays 9995, banner 9999.

### Service Worker / Cache
- App-cache `svr-pwa-c-vX`; **tile-cache `svr-pwa-c-tiles-v2`** (CORS-requests, alleen `response.ok && type cors/basic` cachen, plain fetch-fallback niet cachen), **max 600 entries** FIFO (`trimTileCache()`). Activate verwijdert oude `svr-pwa-c-v*` + oude opaque `svr-pwa-c-tiles` en trimt v2.
- Cross-origin gaat naar netwerk, behalve exact geprecachede URLs. **Geen generieke runtime-caching.** `/api/*` (incl. `/api/images/*` en dus thumbnails) network-only, nooit in Cache Storage.
- Update-route: `updateViaCache:'none'` + eenmalige `controllerchange`-reload (met `hadController`-guard) + `version.json`-probe (1×/min per doelversie, bewust **niet** in precache) + `pageshow persisted`-force-reload; `?v=`-assets network-first.
- **Bekend/geaccepteerd:** de activate-handler wist caches van andere varianten op dezelfde github.io-origin (C wist B-caches en andersom). Geen fix nodig — varianten zijn voorbeelden, geen productie.

### Branches & Publishing
- `main` = werkbranch; GitHub Pages bouwt van `main / (root)`. `detail-sheet` en `feature/mobile-bottom-sheet` = oudere/backup-branches, niet meer deployen. De oude UI van `feature/mobile-bottom-sheet` wordt nu onderhouden als de aparte repo SVRpwaNF (`e60manuels/SVRpwaNF`, branch `main`). Commit/push naar `main` alleen na expliciet OK van de gebruiker; nooit force-push; **nooit naar `SVRpwa-backend` (B) pushen**.
- De shared Worker (`svr-backend`, géén remote) deployen is een aparte, expliciete stap — nooit als bijeffect van een PWA-commit. Rollback: `npx wrangler rollback <vorige-versie-id>`.
- Versie: `bump-version.ps1` synct alle plekken (zie Versioning).

### Never commit
`sheet-movement-reference.md`, `*.fixed`, `tools/cdp_*.js`, `tools/probe*.js`, `tools/cdp_probe.py`, `tools/thumbs-out/`, `storage_report*.json`, `screenshots/`, `svrpwac-inventaris/`, `.env`/`*.env` en **alle credentials/secrets** (ook niet in commitmessages/logs) — zie `.gitignore`.

---

## Building and Running

```bash
python -m http.server 8001 --bind 0.0.0.0   # 0.0.0.0 is nodig voor de usb-tunnel
```

Open daarna `http://localhost:8001`.

- **Lokale map:** `C:\Users\emanu\AndroidStudioProjects\SVRpwaC`
- **Git remote:** `origin` = https://github.com/e60manuels/SVRpwaC.git (deploy = push naar `main`; Pages bouwt van die branch). `.nojekyll` laat Jekyll bestanden ongemoeid.

> Let op: B lokaal op 8000, C op 8001. Lokaal gescheiden origin, maar op `github.io` zelfde origin → `svrc_*` + `svr-pwa-c-*` prefix nodig.

---

## Versioning (bij elke wijziging synchroniseren)

**Gebruik het script, verander de versie niet met de hand:**

```powershell
.\tools\bump-version.ps1 -Bump patch   # 1.7.1 -> 1.7.2
.\tools\bump-version.ps1 -Bump minor   # 1.7.1 -> 1.8.0
.\tools\bump-version.ps1 -To 1.7.1     # expliciet
```

Het script raakt alle plekken hieronder en controleert daarna of er restanten
van de oude versie overblijven. **Dit is niet vrijblijvend:** de service worker
serveert de app-shell cache-first en herkent een nieuw script alleen aan een
verhoogde `CACHE_NAME`. Zonder versiebump blijft de oude `js/app.js` uit de
cache geserveerd en zie je je eigen wijzigingen niet, ook niet na een hard
reload of het wissen van sitegegevens.

De versie staat op **meerdere plekken** en moet overal gelijk omhoog:

| Bestand | Plek |
| --- | --- |
| `js/config.js` | `window.SVR_PWA_VERSION = '1.7.x'` |
| `js/app.js` | regel ~3: `window.SVR_PWA_VERSION = "1.7.x"` |
| `js/pwa_install.js` | `const APP_VERSION = "1.7.x"` |
| `sw.js` | `const CACHE_NAME = 'svr-pwa-c-v1.7.x'` |
| `index.html` | `?v=1.7.x` op `local_style.css`, `custom_styles.css`, `config.js`, `app.js`, `pwa_install.js` |
| `version.json` | `{ "version": "1.7.x" }` (versiepobe, zie v1.6.9) |

- Let op: `version.json` moet bewust **niet** in de SW-precache; hij wordt bij opstart met unique querystring opgehaald om de CDN-cache te omzeilen.

- Kaart-tile-cache: `svr-pwa-c-tiles-v2` (zie Service Worker hierboven)
- localStorage-namespace: `svrc_*` (favorites, help, install-banner, campsite-cache, `svrc_show_thumbnails`, `svrc_api_base`, `svrc_filter_data_cache`)
- Cache-strategie: zie sectie Service Worker / Cache (`/api/*` altijd network-only)
- Controleer na edits: `node --check js/app.js js/config.js js/pwa_install.js sw.js`

---

## Bottom sheet (mobiel)

Alles staat in één IIFE: `// [SECTION: MOBILE_BOTTOM_SHEET]` in `js/app.js`, direct na de INITIALIZATION-sectie. Publieke API via `window.mobileSheet`.

**Markup** (`index.html`): `#sheet-backdrop`, `#mobile-sheet` (handle, header met titel, `#sheet-list`).

**Niveaus** (CSS-variabelen op `:root`, alleen binnen `@media (max-width: 1023px), (orientation: portrait)`):

| Stand | Hoogte | Inhoud |
| --- | --- | --- |
| `is-peek` | `--sheet-peek` (JS, 44–74px) | handgreep + titel met aantal campings (laagste stand; volledig verbergen bestaat niet meer, v1.7.82) |
| `is-half` | `--sheet-half` (CSS, 152px ON / 118px OFF thumbnails, zie Tegel-layout) | zwevende statisch pale-gele tegel direct op de kaart (geen band/handgreep) |
| `is-vol` | `top` tot `bottom: 0` | de volle lijst |

Het sheet heeft **geen `--sheet-full`**: `height: auto` met `top: var(--header-height)` en `bottom: 0`. Zo volgt het de header automatisch en kan de hoogte niet uitlopen op een oude waarde. De bovenzijde van het sheet draagt dezelfde blauwe lijn als de onderrand van de hero-header (`3px solid rgb(1, 139, 211)` op `#mobile-sheet`); strak van rand tot rand (bovenhoeken recht, sinds v1.7.102). Het headerlogo is sinds v1.7.83 het nieuwe liggende SVR-logo (`icons/logo-svr-DolVLS-h.svg`, 40px hoog op mobiel, `width:auto`); de oude `svr_2018.png` staat nog in de repo maar wordt niet meer gebruikt/gecached. De padding rond de tegel in het sheet is bewust asymmetrisch (v1.7.84): boven de tegel 6px (list `padding-top`), binnen de tegel `.card-body` 7px boven/onder (alleen in `#sheet-list`, desktop-lijst houdt 10px), en onder de tegel 12px slack — meer dan boven, omdat de Android-navigatiebalk de onderste strook (deels) afdekt. (`--sheet-half` is een constante per thumbnail-mode, geen kaartmeting meer; `measureHalfHeight` leest de actieve `--tile-h-on/off`-var.) Op iOS komt daar sinds v1.7.91 de gemeten `env(safe-area-inset-bottom)` bij (34px op een iPhone met notch, via een meetprobe naast `peekProbe`): iOS heeft geen navigatiebalk, dus met alleen 12px vielen de onderste tegelhoeken in de afgeronde schermhoeken en onder de home-indicator. Bewust iOS-only (`IS_IOS` in de sheet-IIFE): op Android leest die env 36px terwijl de balk 48px afdekt, dus daar blijft de getunede 12px staan. De actieknoppenstack volgt via `--sheet-half` automatisch mee. De lijst vult `.mobile-sheet-content` sinds v1.7.92 via flex (`flex: 1 1 auto; min-height: 0` op `#sheet-list`, en `.mobile-sheet-content` is zelf een flexkolom met dezelfde grijze achtergrond) in plaats van `height: 100%`: Safari lost percentagehoogtes van kinderen van een flex-item niet altijd op, waardoor de grijze lijstachtergrond op iOS bij de tegel eindigde en het wit van het sheet eronder zichtbaar werd (boven de tegel klopte het wel, omdat dat deel nog binnen de lijst viel). De halve stand is hierdoor ~6px lager dan met 10/10/8. De help-overlay verankert zijn bubbels sinds v1.7.85 runtime aan de werkelijke knoppen (`positionHelpItems` bij `showHelp`, opnieuw na een sheet-settle zolang de overlay openstaat) i.p.v. vaste pixelposities in HTML/CSS; de verouderde bubbel 'Wissel tussen Lijst en Kaart weergave' is verwijderd (die knop bestaat op mobiel niet meer). Sinds v1.7.86: de zoekbalk-bubbel staat aan de linker schermrand met de pijl op het veldmidden, de info-bubbel hangt 22px onder de zoekbalk-bubbel met een korte 24px-pijl, en er is een sheet-chip ('Veeg zijwaarts voor de volgende camping') die alleen in `half` zichtbaar is, gecentreerd net boven de tegel met een pijl naar beneden op de tegel. Kleurenschema sinds v1.7.96 (bewust als 'optie A' neergezet; optie B — titel als witte pil op de gele band — is in v1.7.97/98 geprobeerd en in v1.7.99 teruggedraaid, optie A is de voorkeur, C nog niet gebouwd): de sheetband (`.mobile-sheet-header`) is SVR-geel zoals de hero-header, de titel staat in donkerblauw `#005B99` (leesbaarder op geel dan `--svr-blue`), de handgreep is `rgba(0,91,153,.35)`, de lijstachtergrond is warm grijs `#F7F2E7` (op `.mobile-sheet-content` én `#sheet-list`), de tegel in het sheet is wit met 12px radius en zachtere schaduw (`0 2px 8px rgba(0,0,0,.12)`, alleen `#sheet-list .camping-card` — desktop-lijst houdt 8px/`0 1px 3px`), en de actieve tegel heeft een pale-gele tint `#FFF4CC` i.p.v. het oude pale-blauw; de gele outline en driehoeken zijn bewust ongewijzigd gebleven, zodat ze één doorlopende vorm blijven.

**Belangrijke valkuilen die al een keer hebben opgeleverd:**

- `touch-action: none` mag **niet** op `#mobile-sheet` staan, want die geldt voor alle descendants en blokkeert dan het scrollen van de lijst. Alleen op `.mobile-sheet-handle` en `.mobile-sheet-header`.
- `touch-action` wordt bij het begin van een gebaar vastgelegd en kan niet per richting verschillen. De lijst staat daarom altijd op `pan-y` bij `vol`; een `touchmove`-listener met `preventDefault` neemt het scrollen over wanneer de lijst bovenaan staat en je omlaag veegt.
- De drempels waarmee `snapFromTranslate` een stand kiest liggen **midden tussen de opeenvolgende standen**, berekend in pixels. Vaste percentages van het scherm werken niet: de balk is nauwelijks 6% van het scherm hoog en je schiet er doorheen.
- De settle na het loslaten is een WAAPI-animatie (`sheet.animate`, compositor), geen JS-spring/rAF-loop meer (v1.7.81). `applySnap` meet het doel vers via `measureSnapPoints()` (ook `translateFor`/`snapFromTranslate` lezen daaruit; `measureHalfHeight` meet de half-hoogte zonder de CSS-var te schrijven) en start de animatie **synchroon in dezelfde taak als de pointerup**; alle neveneffecten (selectie-sync/-clear, `fitHalfToCard`, carousel-scroll, `alignCardToTop`, body-klassen, backdrop, jQuery show/hide, hint) draaien pas in `applySnapSideEffects` na `animation.finished`. Nooit meer synchroon werk tussen pointerup en animatiestart zetten — dat was de release-pauze (gemeten: half→peek 352ms en half→vol 1344ms in de emulator; met de neveneffecten overgeslagen 78ms/4ms). De inline transform blijft tijdens de animatie bevroren staan en `.is-dragging` blijft aan tot de animatie klaar is; bij `finished` eerst `anim.cancel()`, dan inline wissen. Duur/easing komen uit `settleTiming`: beginsnelheid van de cubic-bezier (`y1/x1 * afstand/duur`) matcht de loslaatsnelheid; die schat `estimateReleaseVelocity` uit de laatste 100ms move-samples (ook als de laatste move ouder is; >150ms stilstaan = hold = snelheid 0). Met `?perf=1` logt de sheet-IIFE per settle `[sheet-perf]` (sync-taak rond pointerup, tijd tot eerste bewogen frame, gemiste frames, langste longtask) en zet hij het record in `window.__sheetPerf`. Let op: tijdens de animatie staat de selectie-pin nog even op de kaart (clearen gebeurt pas bij settle).
- Statisch sheet (v1.7.88): `SHEET_STATIC = true` in de sheet-IIFE forceert elke `applySnap` op mobiel naar `half`, blokkeert het verticale slepen in `onPointerDown` en verbergt de handgreep-pill (`#mobile-sheet.is-static .mobile-sheet-handle {display:none}`; de fit-meting maakt het sheet daardoor 15px lager). Alle dynamische code (snapstanden, drag, backdrop, peek/vol-CSS) blijft aanwezig: `SHEET_STATIC` op `false` zetten herstelt het volledige dynamische gedrag. In statische modus slaat de vroege sheet-back-tak in `onpopstate` over (`mobileSheet.isStatic()`), zodat de back-druk naar de exit-bevestiging/historie gaat; paneel-back (detail/filter/fav) loopt ongewijzigd via de DOM-panelen-check en `restoreState`. Horizontale tegel-carousel, hint en detail-taps werken ongewijzigd.
- De header heeft een **vaste** hoogte (60px, of 96px met chipsbalk, plus de statusbalk). Een hoogte uit de inhoud (`min-height`) laat een gat onder het zoekveld ontstaan.
- `window.syncHeaderHeight()` zet de CSS-variabele `--header-height` **niet**; dat zou een lus geven. De functie hertekent alleen de kaart en meet het sheet opnieuw.

**Gedragingen die je niet per ongeluk mag terugdraaien:**

- Het sheet staat altijd op 'half' zodra er nieuwe resultaten zijn (in `renderResults`, v1.7.69): de eerste tegel is geselecteerd (gele pin + `.sheet-item-active` via `selectFirstCampingInSheet`), behalve als er een paneel open staat. Dus ook een nieuwe zoekopdracht, het kruisje (`resetSearch`) en filters toepassen/wissen landen op de tussenstand met de eerste camping. Leeg resultaat blijft 'peek'. Vóór v1.7.65 was dit 'peek' — niet terugdraaien zonder de carousel hieronder te herzien.
- In 'half' is `#sheet-list` een horizontale scroll-snapcarousel (`body.sheet-half` in `local_style.css`): swipe links/rechts pagineert tegel voor tegel door de gerenderde kaarten (niet alleen de relevantie-subset in de balktekst), de sheet blijft op half-hoogte. Bij settle (`scrollend`/debounce) synct `syncMobileSelectionForCard` de selectie: gele pin verhuist, tegel gehighlight, `fitHalfToCard` (herstelt de CSS-var, geen inline-schrijf meer), kaart schuift alleen met `panInside` als de marker onder het sheet zou vallen (`window.__pagingPanGuard`). Geen pijltjes/positie-indicator in de header (bewust verwijderd, v1.7.69). In 'vol' is de lijst weer verticaal; `applySnap('vol')` lijnt de actieve tegel aan de bovenkant. Fase 2: horizontale veeg op het fotogebied van een tegel moet straks alleen foto's scrollen (zie commentaar bij de scrollend-handler in de sheet-IIFE).
- De eerste back-druk zet het sheet terug op de balk (`open('peek')`, niet helemaal dicht, want de balk toont het aantal campings); pas de volgende navigeert verder (`onpopstate`).
- De zoekknop `#toggleView` bestaat niet meer op mobiel; hij is uit de stapel verwijderd en de klik-handler is desktop-only.
- `BACKDROP_SNAPS = ['vol']`: geen backdrop bij 'half'. Die lag over de hele kaart (`inset: 0`) en maakte die donker zodra het sheet omhoog kwam.
- Actieknoppenstack (`.map-actions-stack`: menu, huidige positie, scroll-naar-boven, filters) is **dynamisch** (v1.7.74, teruggedraaid t.o.v. de vaste plek uit v1.7.71/v1.7.72): `peek` net boven de balk (`--sheet-peek + 12px`), `half` net boven de tussenstand (`--sheet-half + 12px`), en in `vol` onderaan (`20px + safe-area`, over de lijst), met `transition: bottom 0.28s` gelijk aan het sheet. De standen komen uit de `body.sheet-*`-klassen die `applySnap` zet. De locatieknop (`#locateBtn`) hoort altijd bij de stack en wordt in `applySnap` in elke mobiele sheetstand getoond (v1.7.72; hij zat verborgen in half/vol). De outline van de actieve tegel (`.sheet-item-active`) is SVR-geel (`--svr-yellow`, v1.7.71). Het `pwaC`-watermerk onder de stack is verwijderd en staat nu in de help-overlay naast het versienummer (`#pwa-version-display`).
- Veegaanwijzing in `half` (v1.7.75+, experimenteel — vorm/timing naar smaak aan te passen): de actieve tegel draagt op `body.sheet-half` ingevulde gele driehoeken **als deel van de rand** (v1.7.78): volledig buiten de tegel, basis (22px hoog) exact op de ingesnoerde randlijn (2px binnen de kaartkant), punt 10px buiten de kaart in de 12px-goot van de lijst, puur `var(--svr-yellow)` zonder rand/stickerachtige omlijning. CSS-borderdriehoeken op de pseudo's (`right/left: -10px` met 12px border = basis op de randlijn): `::after` rechts (`border-left`, `:not(:last-child)`), `::before` links (`border-right`, `:not(:first-child)`); dus rechts-only op de eerste tegel, beide daartussen, links-only op de laatste, geen bij één resultaat. `pointer-events: none`, niet tikbaar. Daarvoor heeft de actieve tegel in `half` `overflow: visible` (anders knipt `.camping-card` de driehoek) plus `position: relative; z-index: 1`, zodat hij over de buurtegel heen tekent. Eerdere vormen (v1.7.75 binnenin, v1.7.76/77 als chevron-sticker op de rand) zijn bewust vervangen — die lagen óp de rand i.p.v. erdeel van te zijn. Daarnaast speelt `scheduleCarouselHint()`/`playCarouselHint()` (sheet-IIFE; gepland vanuit `applySnap('half')` én vanuit `onCarouselSettled`, 750ms vertraging, bij te verre scrollpositie tot 3× herpróben na 400ms) twee heen-en-weer-nudges van 44px met pulserende driehoek (`#sheet-list.carousel-hint`), totdat de gebruiker zelf horizontaal veegt **in deze sessie** (`markCarouselHintSeen()` bij `touchend` met |dx| > 24 → `sessionStorage['svrc_half_swipe_hint_seen_v2']`; bewust géén localStorage meer (v1.7.78): één horizontale veeg zette dat vlaggetje voorgoed, waarna een koude start nooit meer bewoog). Basis-tegel is de actieve of, zonder selectie, de eerste zichtbare; snappositie-tolerantie 80px. Tijdens de nudge staat `scroll-snap-type` tijdelijk op `none` (inline, oude waarde in `carouselHintPrevSnap`): met `x mandatory` snapt élke scrollTo naar een niet-snappositie direct terug (ook instant `scrollLeft`), gemeten in Chrome — zonder dit gebeurde de nudge simpelweg niet. Bij einde/annuleren wordt de snap hersteld en pas daarna evt. teruggescrold naar `carouselHintStartPos`. Tijdens de hint blokkeert `carouselHintPlaying` de settle-sync (`scheduleCarouselHint` plant dan ook niet opnieuw); `touchstart` annuleert en herstelt de scrollpositie; bij `prefers-reduced-motion` geen nudge/puls, alleen de statische driehoeken.
- Permanente actieve tegel in `half`/`vol` (v1.7.79): zodra het sheet een tegel toont, is er precies één `.sheet-item-active` (gele rand + driehoeken + gele pin). `applySnap('half')` roept daarom `syncMobileSelectionForCard(card)` aan voor de doel-tegel (actief of eerst zichtbare) en `applySnap('vol')` idem als er geen actieve tegel is. Vóór v1.7.79 werd de selectie bij het terugkeren uit `peek` (waarin hij bewust gewist wordt) pas hersteld bij de eerste horizontale settle, waardoor rand en driehoeken in `half` ontbraken tot de eerste veeg. In `peek` blijft de selectie gewist: de lijst is daar onzichtbaar en een gele pin zonder context op de kaart is bewust niet gewenst. Sinds v1.7.82 is er geen `collapsed` meer: `peek` is de laagste stand, slepen clamt op de balkhoogte, `mobileSheet.collapse()` betekent 'naar peek' en `applySnap('collapsed')` valt terug op `peek`; `isOpen()` is op mobiel altijd waar, dus `onpopstate` bepaalt sheet-back vs paneel-back nu aan de DOM-open-status van detail/filter/favorieten.

---

## Data-model (API)

Camping-objecten uit de backend hebben deze vorm (afwijkend van de hoofd-PWA!):

```js
{
  id: "...",
  geometry: { coordinates: [lng, lat] },   // let op: [lng, lat]
  properties: { name: "...", city: "...", type_camping: "..." },
  distM: 12345
}
```

Gebruik dus **`obj.properties.name`**, **`obj.properties.city`**, **`obj.geometry.coordinates[1]=lat` / `[0]=lng`**.

`/api/map-objects` voegt sinds de thumbnail-Worker `properties.first_image` toe (eerste image-pad uit `images`, `null` bij de 9 campings zonder foto) — tegels gebruiken dit voor thumbnails, met `images[0]` als fallback bij `/api/objects`-resultaten. Er is géén `obj.naam/stad/lat/lng`.

---

## Belangrijke functies en secties in `js/app.js`

- `// [SECTION: INITIALIZATION]` (~r49): opstart, `window.loadStaticCampsites` (~r160), `resetSearch` (~r651)
- `// [SECTION: CSV_SEARCH_LOGIC]` (~r208): gemeentedata (`assets/Woonplaatsen_in_Nederland.csv`), `getCoordinatesWeb` → `{ latitude, longitude }`
- `// [SECTION: NETWORK_PROXY]` (~r287): `fetchCampingObjects`, `fetchFilterData`, `fetchDetailData`
- Zoeken: `normalizeSearchText` (r10), `getCampingNameMatches` (r23), `campingSearchIndex` (opgebouwd in `loadStaticCampsites`), `getSuggestionsLocal` (plaatsen 📍 eerst, dan campingnamen ⛺)
- De lokale campingindex dekt alleen de startlading (500 km rond NL-centrum, 889 campings): campings daarbuiten (bv. chantegril in Liginiac, 777 km) zaten nooit in de zoekhulp, ook al werkte Enter wél (Nominatim-geocodeur → plaatszoekroute). Sinds v1.7.89 vult de zoekhulp zich debounced (350 ms) aan met server-campings via `fetchServerCampingSuggestions` (`/api/objects?search=…`, geen lat/lng → wereldwijd, max 12, per term gecachet); een klik geeft het campingobject mee als `window._searchCamping`. De submit-terugval in `performSearch` probeert na een lokale misser alsnog `fetchCampingObjects(null, null, {search, noGeo, ignoreFilters})`. Bij één match laadt `ensureCampingNeighbourhood` eerst de buurt van die camping (zet `staticCampsites` + merge in de index), anders zou `nearestCampingsAround` de 10 dichtstbijzijnde NL-campings renderen. Zoeken op SVR-campingnummer (laatste 3 cijfers van de `svr_id`, bv. 176/090) is bewust nog niet gebouwd — eerst SVR vragen. Sinds v1.7.90 vouwt `normalizeSearchText` ook niet-decomponerende letters (ß→ss, æ→ae, œ→oe, ø→o, ł→l, đ/ð→d, þ→th), en er is een eenmalige globale-indexterugval (`ensureGlobalCampingIndex`: alle 1164 campings in één `/api/map-objects`-call zonder geo/filters, per sessie gecached, via `mergeCampingIntoSearchIndex` in de index gemerged) voor termen die lokaal én op de server missen — de server-`LIKE` vouwt accenten niet, dus `kralovec` miste `královec` (757 km, Tsjechië) op beide routes; de globale index maakt hem daarna accent-ongevoelig lokaal vindbaar. Een echte Worker-fix (gevouwen zoeken in SQL/JS) is niet gedaan: vereist `wrangler login` + deploy.
- `window.performSearch` (~r2062): `_searchIntent` = `'place'`/`'camping'`; camping-suggestie → direct `renderCampingResults`; geocoding mislukt → fallback op campingnamen (offline-proof)
- `renderCampingResults` (r1236), `getPlaceSearchViewBounds` (r1221), `centroidOf` (r1187), single-match `map.fitBounds`
- `renderResults` (~r2666): lijstkaarten (naam klikbaar naar detail) + markers, gebatcht. De kaart-HTML staat in `buildCampingCard(obj)`.
- `buildCampingMarker(obj)`: bindt de popup **alleen op desktop**; op mobiel een click-handler naar `selectCampingOnMobile(marker, obj)`. De marker bewaart `marker.camping = obj`.
- `selectCampingOnMobile(marker, obj)`: het originele pinnetje blijft het standaard Leaflet-icoon, dus **geen `setIcon`** (dat gaf of een relatieve url = broken image, of een kleiner icoon). De herkenning is een losse, niet-interactieve gele-pinmarker (`campingYellowPinIcon()`: inline SVG in een `divIcon` met `className: 'svr-yellow-pin'`, 25 bij 41, anchor [12, 41], fill `#FDCC01`, stroke `#005B99`, geen grotere pin dan de blauwe) in `top10Layer`, zodat die ook zichtbaar is als de originele marker in een cluster zit én nooit zelf geclusterd wordt. `zIndexOffset: 10000` (sinds v1.7.95: Leaflet stuurt de z-index op offset + scherm-y, dus 10000 ligt altijd boven elke andere marker — clusters én de centrum-pin met offset 2000 — zodat de gele pin altijd volledig zichtbaar is; dit keert de eerdere bewuste offset van 1 om). **De SVG staat inline in de html van de divIcon**; de enige CSS-afhankelijkheid is `.leaflet-div-icon.svr-yellow-pin` in local_style.css, die Leaflets standaard witte achtergrond/rand van de divIcon uitschakelt. Verder: het kaartje via `[data-camping-id]` met `.sheet-item-active`, titel ongemoeid, `open('half')` en `map.panInside(latlng, { paddingBottomRight: [0, --sheet-half + 12] })`.
- `alignCardToTop(card)` (in de sheet-IIFE, ook beschikbaar als `window.mobileSheet.alignCardToTop`): zet het kaartje tegen de header met `scrollTop += (cardRect.top - listRect.top)`, dus op de werkelijke geometrie en niet op `offsetTop`. Aangeroepen 360ms na `open('half')`, als de sheet-stand en dus de hoogte van het scrollgebied definitief zijn, en in `applySnap('vol')` wanneer er een `.sheet-item-active` is (anders reset die de scrollTop naar 0).
- Detail: `window.showSVRDetailPage` (~r1536), hartje `id="heart_{id}"` → `window.toggleSVRFavorite`
- Panelen: `window.openRightPanel(type)` / `window.closeRightPanel()`, `onpopstate` — `type` ∈ `detail`/`filter`/`favorites`; mobiel via floating sheets (`mobileDetailFloat`, `mobileFilterFloat`, favorites-float), desktop via right panel/overlay.
- Thumbnails: `showThumbnailsEnabled()` / `setShowThumbnails(on)` (menu-toggle, alleen class+LS), `thumbUrlFromFirstImage(first)` → `/api/images/...?size=thumb`; tegel-HTML in `buildCampingCard` (ON: grid met `.card-thumb`, logo-placeholder bij geen foto/fout/laden).

### Favorieten
- Opslag: `localStorage['svrc_favorites']` (JSON-array van object-id's)
- Functies: `toggleSVRFavorite`, `isSVRFavorite`, `getFavoriteIds`, `saveFavoriteIds`, `showFavorites`, `hideFavoritesOverlay`, `closeFavoritesOverlay`, `openFavoriteDetail`, `openFavoriteMap`, `clearFavorites`, `renderFavoritesOverlayContent`
- Overlay: `#svr-favorites-overlay` (DOM aangemaakt in de init-IIFE), footer-knop `#svr-favorites-reset-btn` ("Wis favorieten")
- `renderFavoritesOverlayContent` filtert `window.staticCampsites` op de opgeslagen id's — favorieten van campings buiten de huidige dataset tonen geen kaart
- Menu-item: `#menu-favorites` in `toggleMapMenu` ("Toon favorieten")

---

## Development Conventions

- **UI-teksten** in het Nederlands, **code-identifiers** in het Engels
- JavaScript: ES6+, IIFE-encapsulatie; **geen comments toevoegen** tenzij gevraagd
- **Commits:** conventional commits met versie-suffix, bijv. `feat(list): campingnaam klikbaar naar detailpagina (v1.6.3)`
- **Versie omhoog** bij elke commit van functionele code (zie Versioning hierboven)
- **Commit/push alleen na expliciete vraag** van de gebruiker
- Maak de kleinste wijziging die de aanvraag oplost; vervang een nauwe aanvraag nooit door een breed generiek mechanisme (bv. "cache alle GETs"); als de voor de hand liggende oplossing breder is dan de aanvraag, vraag eerst om bevestiging.
- **Eén commit per taak**, alleen na expliciete bevestiging; commit/push naar `main` alleen na expliciet OK van de gebruiker, nooit force-push, en nooit naar de `SVRpwa-backend`-remote (B) pushen.
- De `svr-backend`-repo heeft **geen remote** — Worker-wijzigingen daar alleen lokaal committen/deployen na expliciete instructie (deploy is een aparte stap, zie Thumbnails).
- Scope-discipline: half-state-tegelwijzigingen alleen in `body.sheet-half #sheet-list`; desktop, Favorieten-tegels, detail/filter/fav-sheets en de Service Worker alleen raken als de taak dat vraagt.

---

## Known Issues / Aandachtspunten

1. **Service-worker-updateroute:** sinds v1.6.5 registreert `index.html` met `{ updateViaCache: 'none' }` + éénmalige `controllerchange`-reload, en gebruikt de app-shell fetch `{ cache: 'no-cache' }`. Daarmee wordt een nieuwe SW bij de eerstvolgende reload direct opgepikt i.p.v. pas na de `max-age=600` van GitHub Pages/Fastly. Sinds **v1.6.9** vangt daarnaast een `version.json`-pobe bij opstart de gevallen af waarin de CDN-edge nog byte-identiek oude `sw.js` uitserveert (éénmalige automatische reload bij mismatch).
2. **jQuery** wordt nog deels in `app.js` gebruikt; verdere modernisering in overleg.
3. **Install-prompt:** `beforeinstallprompt` vuurt eenmalig per origin; daarna handmatige fallback via het ⓘ-helpicoon.
4. **CORS:** de app-origin verschilt van de backend. Als de detailpagina na een deploy niet laadt, controleer de CORS-headers van de Worker.
5. **Offline:** zoeken/filteren/detail vereisen live API-toegang; alleen de UI toont een nette "geen internetverbinding"-melding (bewuste keuze).
6. **Variant-caches op gedeelde origin:** activate wist caches van andere varianten op `github.io` (C ↔ B). Bekend en geaccepteerd (voorbeelden, geen productie); geen fix nodig.

---

## Parked / ideeën (niet gebouwd)

- Zoekhulp voor buitenlandse plaatsen en landen (nu gedekt via Nominatim + server/global-index-fallbacks; zie Belangrijke functies).
- Toggle of aparte PWA om floating vs. non-floating varianten te tonen naast elkaar (nu zijn dat aparte repos: `SVRpwaC` (floating sheets, branch `main`) vs. `SVRpwaNF` (oude non-floating UI, branch `main`)).
- Fase 4 (lijst filteren op kaartgebied) — zie Status.

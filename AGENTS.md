# SVRpwaC - Project Context (bottom-sheet variant)

Dit bestand is de werkcontext voor de AI-assistent (opencode) in deze repo. Lees dit vóór je wijzigingen doet. Zie ook `README.md` (mensgerichte docs) en de AGENTS.md van de hoofd-repo `SVRpwa/` (de originele app op de svr.nl-schraapachterkant).

## Project Overview

**SVRpwaC** is de **experimentele variant** van `SVRpwaB` (map/map-repo `SVRpwa-backend`), met als hoofddoel een **mobiel bottom sheet** (Komoot/Google Maps-stijl) voor de kaart/lijst-weergave. De map zelf blijft op mobiel altijd zichtbaar; de lijst zit in een sheet met drie snap-punten (peek/half/vol).

**Belangrijk onderscheid met `SVRpwaB`:**
- **Data komt live uit de API** (`GET /api/objects`, `GET /api/objects/{objectId}`, `GET /api/filter-data`) — er is **géén** `data/campings.json`.
- **Eigen versiereeks** (`1.7.x`), losgekoppeld van B (`1.6.x`) en de hoofd-app (`0.2.x`).
- **Eigen cache-prefix** (`svr-pwa-c` i.p.v. `svr-pwa-b`) én eigen localStorage-namespace (`svrc_*` i.p.v. `svr_*`), zodat C en B naast elkaar op dezelfde origin kunnen draaien zonder clash.
- **Desktop blijft ongewijzigd**: split-screen kaart 60% / lijst 40%, popup bij marker-tap. Sheet alleen op mobiel (`!isDesktopView()`).

## Status (bijgewerkt t/m v1.7.11)

**Klaar en op het toestel getest**

- Bottom sheet met drie niveaus, Komoot-achtig: balk (74px, handgreep + aantal campings), tussenstand (230px, één camping), volledige lijst.
- Vegen regelt beide richtingen; een snelle veeg verplaatst precies één stand.
- Scrollen werkt in de volle lijst; vegen omlaag vanaf de bovenkant neemt het sheet over.
- Het sheet volgt de header via `top: var(--header-height)` en `height: auto`, dus het sluit altijd aan.
- Detailpagina, filter- en favorieten-overlay staan boven het sheet; de backknop sluit eerst het sheet.
- Filteren houdt de zoekopdracht aan i.p.v. het veld te wissen (afwijking t.o.v. B en de andere varianten).
- `#list-container` wordt op mobiel niet meer gebruikt; `renderResults` vult `#sheet-list`.

**Nog te doen**

- **Fase 4** — de lijst filteren op het zichtbare kaartgebied bij `map.on('moveend')`, ~350ms debounce, sorteren op afstand tot het kaartmidden. Nu toont de lijst alle campings ongeacht het kaartgebied.
- **Fase 5** — marker-tap op mobiel: sheet naar 'half', camping in de lijst oplichten en naartoe scrollen (`data-camping-id` staat al op de kaartjes). Desktop houdt de popup.

**Ongetest gebleven** (alleen statisch gecontroleerd, geen browser beschikbaar)

- Scrollsoepelheid bij een lange lijst op een echt toestel.
- Of de kaart verspringt bij het openen van het sheet.
- Veilige randen op een iPhone.

## Testen op de telefoon (uitvoerig)

De telefoon en de pc zitten in deze sessie op hetzelfde campings-wifi. Dat netwerk heeft
client-isolatie: apparaten kunnen elkaar niet bereiken via het IP-adres. Daarom is de
usb-tunnel via adb nodig. Zonder die tunnel werkt het IP-adres van de pc **niet**.

### Eenmalig instellen

1. USB-debugging aan op de telefoon (Instellingen > Over de telefoon > Build-nummer
   zeven keer tikken, daarna Systeem > Ontwikkelaarsopties > USB-debugging).
2. USB-kabel insteken en in het meldingsvenster "USB-debugging toestaan" accepteren.
3. Controleer of de pc de telefoon ziet:

```powershell
adb devices          # moet je toestel als 'device' tonen, niet 'unauthorized'
```

### Testen (steeds opnieuw uitvoeren)

```powershell
cd "C:\Users\emanu\AndroidStudioProjects\SVRpwaC"

# 1. Server starten. Laat dit venster open.
python -m http.server 8001 --bind 0.0.0.0

# 2. In een tweede venster: de usb-tunnel. Herhaal dit elke keer dat je de
#    telefoon opnieuw aansluit, want de koppeling valt dan weg.
adb reverse tcp:8001 tcp:8001
```

Daarna in de browser van de telefoon: **`http://localhost:8001/`**

Let op: `localhost` verwijst op de telefoon naar de telefoon zelf. De tunnel maakt
dat poortje 8001 door naar de pc. Het IP-adres van de pc (`10.1.48.195`) werkt niet
wegens de client-isolatie van het netwerk.

### Snel controleren of het werkt

Werkt het niet, dan is het bijna altijd de verbinding en niet de code. Zo controleer
je dat zelf:

```powershell
# Krijgt de telefoon een HTTP-antwoord terug?
adb shell "(printf 'GET / HTTP/1.0\r\n\r\n'; sleep 2) | toybox nc 127.0.0.1 8001" | Select-Object -First 3
```

Krijg je `HTTP/1.0 200 OK` terug, dan werkt de tunnel en het ligt aan de browser op de
telefoon. Krijg je niets, dan staat de tunnel of de server niet goed.

### Na een wijziging

```powershell
.\tools\bump-version.ps1 -Bump patch
```

Verplicht: de service worker serveert cache-first en herkent een nieuw script alleen
aan een verhoogde `CACHE_NAME`. Zonder versiebump blijft de oude code g served en
lijkt het alsof je wijziging niet werkt. Daarna committen en herladen.

Als de telefoon na het herladen nog de oude versie laat zien, wis dan één keer de
sitegegevens voor `localhost:8001`. In Samsung Internet: het tabbladmenu onderaan,
dan Gegevens wissen. Dat verwijdert de service worker.

Controleer of de nieuwe versie actueel is via de help-overlay, rechtsonder staat
`v1.7.x`.

### Zonder telefoon

In desktop Chrome met DevTools werkt het ook: F12, Ctrl+Shift+M, kies een Pixel- of
iPhone-preset. Let op dat een breed venster in liggende positie `isDesktopView()` is
en dan het mobiele sheet juist níét toont.

### Valkuilen uit deze sessie

- `--bind localhost` in plaats van `--bind 0.0.0.0`: de server luistert dan alleen op
  het IPv6-loopback, waar de usb-tunnel niet binnen komt. De telefoon blijft dan
  "site niet bereikbaar" zeggen.
- Een tweede python-proces op poort 8001: de nieuwe server start dan niet, terwijl
  de oude een verouderde map serveert. Controleer met
  `(Get-NetTCPConnection -State Listen -LocalPort 8001)`.
- Bij het opruimen van tijdelijke bestanden een serverproces per ongeluk gekilld:
  beide draaien onder `python.exe`.


### Architectuur
- Statische PWA, geen build-stap, vanilla JS (jQuery voor een deel van de DOM)
- Leaflet 1.9.4 + Leaflet.markercluster
- Backend: `https://svr-backend.e60-manuels.workers.dev`
- Desktop split-screen: kaart links (60%), lijst/detail/filter rechts (40%); `isDesktopView()` = breedte ≥1024 én liggend
- Mobiel: kaart altijd zichtbaar, lijst in het bottom sheet (`#mobile-sheet` / `#sheet-list`); overlays voor detail/filter/favorieten
- Z-index-ondergrond mobiel: header 1000, actieknoppen 2000, sheet 900, backdrop 850, overlays 9995, install-banner 9999

---

## Building and Running

```bash
python -m http.server 8001 --bind 0.0.0.0   # 0.0.0.0 is nodig voor de usb-tunnel
```

Open daarna `http://localhost:8001`.

- **Lokale map:** `C:\Users\emanu\AndroidStudioProjects\SVRpwaC` (losse clone van `SVRpwa-backend`)
- **Branch:** `feature/mobile-bottom-sheet`
- **Git remote:** **geen** — C is volledig lokaal; er wordt niets gepusht naar `SVRpwa-backend`
- **Productie:** nog niet gepubliceerd. Zodra er een repo `SVRpwaC` met GitHub Pages komt: https://e60manuels.github.io/SVRpwaC/
- **Deploy:** voorlopig niet; C wordt alleen lokaal getest

> Let op: B draait op poort 8000, C op 8001. Origins zijn dus gescheiden, maar `localStorage` en CacheStorage delen per origin — daarom hebben C-keys de `svrc_`-prefix en de SW-cache `svr-pwa-c-*`. Zodra C óók op `e60manuels.github.io` draait (naast B) is die prefix net zo nodig, omdat beide dezelfde origin delen.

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

- Kaart-tile-cache: `svr-pwa-c-tiles`
- localStorage-namespace: `svrc_*` (favorites, help, install-banner, campsite-cache)
- Cache-strategie: app-shell network-first met cache-fallback; statische assets cache-first met `ignoreSearch`; API network-only
- Controleer na edits: `node --check js/app.js js/config.js js/pwa_install.js sw.js`

---

## Bottom sheet (mobiel)

Alles staat in één IIFE: `// [SECTION: MOBILE_BOTTOM_SHEET]` in `js/app.js`, direct na de INITIALIZATION-sectie. Publieke API via `window.mobileSheet`.

**Markup** (`index.html`): `#sheet-backdrop`, `#mobile-sheet` (handle, header met titel, `#sheet-list`).

**Niveaus** (CSS-variabelen op `:root`, alleen binnen `@media (max-width: 1023px), (orientation: portrait)`):

| Stand | Hoogte | Inhoud |
| --- | --- | --- |
| `is-collapsed` | 0 | niets; de kaart vult het scherm |
| `is-peek` | `--sheet-peek` (74px) | handgreep + titel met aantal campings |
| `is-half` | `--sheet-half` (230px) | titel + één camping |
| `is-vol` | `top` tot `bottom: 0` | de volle lijst |

Het sheet heeft **geen `--sheet-full`**: `height: auto` met `top: var(--header-height)` en `bottom: 0`. Zo volgt het de header automatisch en kan de hoogte niet uitlopen op een oude waarde.

**Belangrijke valkuilen die al een keer hebben opgeleverd:**

- `touch-action: none` mag **niet** op `#mobile-sheet` staan, want die geldt voor alle descendants en blokkeert dan het scrollen van de lijst. Alleen op `.mobile-sheet-handle` en `.mobile-sheet-header`.
- `touch-action` wordt bij het begin van een gebaar vastgelegd en kan niet per richting verschillen. De lijst staat daarom altijd op `pan-y` bij `vol`; een `touchmove`-listener met `preventDefault` neemt het scrollen over wanneer de lijst bovenaan staat en je omlaag veegt.
- De drempels waarmee `snapFromTranslate` een stand kiest liggen **midden tussen de opeenvolgende standen**, berekend in pixels. Vaste percentages van het scherm werken niet: de balk is nauwelijks 6% van het scherm hoog en je schiet er doorheen.
- De header heeft een **vaste** hoogte (60px, of 96px met chipsbalk, plus de statusbalk). Een hoogte uit de inhoud (`min-height`) laat een gat onder het zoekveld ontstaan.
- `window.syncHeaderHeight()` zet de CSS-variabele `--header-height` **niet**; dat zou een lus geven. De functie hertekent alleen de kaart en meet het sheet opnieuw.

**Gedragingen die je niet per ongeluk mag terugdraaien:**

- Het sheet opent zichzelf op 'peek' zodra er resultaten zijn (in `renderResults`), behalve als er een paneel open staat.
- De eerste back-druk sluit alleen het sheet; pas de volgende navigeert verder (`onpopstate`).
- De zoekknop `#toggleView` bestaat niet meer op mobiel; hij is uit de stapel verwijderd en de klik-handler is desktop-only.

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

Gebruik dus **`obj.properties.name`**, **`obj.properties.city`**, **`obj.geometry.coordinates[1]=lat` / `[0]=lng`**. Er is géén `obj.naam/stad/lat/lng`.

---

## Belangrijke functies en secties in `js/app.js`

- `// [SECTION: INITIALIZATION]` (~r49): opstart, `window.loadStaticCampsites` (~r160), `resetSearch` (~r651)
- `// [SECTION: CSV_SEARCH_LOGIC]` (~r208): gemeentedata (`assets/Woonplaatsen_in_Nederland.csv`), `getCoordinatesWeb` → `{ latitude, longitude }`
- `// [SECTION: NETWORK_PROXY]` (~r287): `fetchCampingObjects`, `fetchFilterData`, `fetchDetailData`
- Zoeken: `normalizeSearchText` (r10), `getCampingNameMatches` (r23), `campingSearchIndex` (opgebouwd in `loadStaticCampsites`), `getSuggestionsLocal` (plaatsen 📍 eerst, dan campingnamen ⛺)
- `window.performSearch` (~r2062): `_searchIntent` = `'place'`/`'camping'`; camping-suggestie → direct `renderCampingResults`; geocoding mislukt → fallback op campingnamen (offline-proof)
- `renderCampingResults` (r1236), `getPlaceSearchViewBounds` (r1221), `centroidOf` (r1187), single-match `map.fitBounds`
- `renderResults` (~r2666): lijstkaarten (naam klikbaar naar detail) + markers, gebatcht
- Detail: `window.showSVRDetailPage` (~r1536), hartje `id="heart_{id}"` → `window.toggleSVRFavorite`
- Panelen: `window.openRightPanel(type)` / `window.closeRightPanel()`, `onpopstate` — `type` ∈ `detail`/`filter`/`favorites`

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

---

## Known Issues / Aandachtspunten

1. **Service-worker-updateroute:** sinds v1.6.5 registreert `index.html` met `{ updateViaCache: 'none' }` + éénmalige `controllerchange`-reload, en gebruikt de app-shell fetch `{ cache: 'no-cache' }`. Daarmee wordt een nieuwe SW bij de eerstvolgende reload direct opgepikt i.p.v. pas na de `max-age=600` van GitHub Pages/Fastly. Sinds **v1.6.9** vangt daarnaast een `version.json`-pobe bij opstart de gevallen af waarin de CDN-edge nog byte-identiek oude `sw.js` uitserveert (éénmalige automatische reload bij mismatch).
2. **jQuery** wordt nog deels in `app.js` gebruikt; verdere modernisering in overleg.
3. **Install-prompt:** `beforeinstallprompt` vuurt eenmalig per origin; daarna handmatige fallback via het ⓘ-helpicoon.
4. **CORS:** de app-origin verschilt van de backend. Als de detailpagina na een deploy niet laadt, controleer de CORS-headers van de Worker.
5. **Offline:** zoeken/filteren/detail vereisen live API-toegang; alleen de UI toont een nette "geen internetverbinding"-melding (bewuste keuze).

---

## Geport uit de hoofd-PWA (v1.6.4 + v1.6.9)

In v1.6.4 zijn vanuit `SVRpwa/` geport: favorieten (opslag, hartje, overlay, wis-knop, menu-item), campingnaam-zoek (plaats-eerst + naamsuggesties, min. 3 tekens), `#searchResetBtn`, single-camping zoom-fix en de bijbehorende CSS/z-index-aanpassingen. Zie commit `156f347`.

In **v1.6.9** is de `version.json`-pobe geport (commit `9b09028`): bij opstart wordt de serverversie vergeleken met `window.SVR_PWA_VERSION`; bij mismatch → toast + éénmalige automatische reload, onafhankelijk van de SW-update-timing en de Fastly-CDN-edge.

In **v1.6.14** (geport uit hoofd-PWA v0.2.89) zijn de tablet-layoutfixes overgenomen (commit `402c9a8`):
- `manifest.json`: `"orientation": "portrait"` verwijderd — geïnstalleerde PWA draait nu vrij mee, zodat tablets liggend de desktop 2-pane-view krijgen (telefoons behouden de portrait-UX via `#portrait-lock`).
- `js/app.js`: mobiele overlay-media-query (`#svr-filter-overlay`/`#svr-favorites-overlay`) verruimd van `max-width: 767px` naar `@media (max-width: 1023px), (orientation: portrait)` — geen unstyled gat meer op 768–1023px (bv. 1280×800-tablet in portrait).

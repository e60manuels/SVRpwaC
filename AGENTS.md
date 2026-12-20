# SVRpwaC - Project Context (bottom-sheet variant)

Dit bestand is de werkcontext voor de AI-assistent (opencode) in deze repo. Lees dit vóór je wijzigingen doet. Zie ook `README.md` (mensgerichte docs) en de AGENTS.md van de hoofd-repo `SVRpwa/` (de originele app op de svr.nl-schraapachterkant).

## Project Overview

**SVRpwaC** is de **experimentele variant** van `SVRpwaB` (map/map-repo `SVRpwa-backend`), met als hoofddoel een **mobiel bottom sheet** (Komoot/Google Maps-stijl) voor de kaart/lijst-weergave. De map zelf blijft op mobiel altijd zichtbaar; de lijst zit in een sheet met drie snap-punten (peek/half/vol).

**Belangrijk onderscheid met `SVRpwaB`:**
- **Data komt live uit de API** (`GET /api/objects`, `GET /api/objects/{objectId}`, `GET /api/filter-data`) — er is **géén** `data/campings.json`.
- **Eigen versiereeks** (`1.7.x`), losgekoppeld van B (`1.6.x`) en de hoofd-app (`0.2.x`).
- **Eigen cache-prefix** (`svr-pwa-c` i.p.v. `svr-pwa-b`) én eigen localStorage-namespace (`svrc_*` i.p.v. `svr_*`), zodat C en B naast elkaar op dezelfde origin kunnen draaien zonder clash.
- **Desktop blijft ongewijzigd**: split-screen kaart 60% / lijst 40%, popup bij marker-tap. Sheet alleen op mobiel (`!isDesktopView()`).

## Status (bijgewerkt t/m v1.7.176 help-overlay left-stack 4 + right near icons + sideways middle tile)

- v1.7.176 help-overlay final (branch detail-sheet, per screenshots info-overlay.png/info-overlay2.png):
  - Map overlay `rgba(0,0,0,0.4)` → `0.28` zodat kaart beter zichtbaar.
  - Right column chips (Bekijk SVR website, Toon locatie, Filter op landen...) terug naar right tight bij iconen (gap 14px, translateY -50%, `arrow-right` voor menu/locate, `arrow-down-right` diagonal voor filter). Logging glitch fix: `transition:none` op stretch/triangle, meten via text-width-only niet bubble+line, rAF + hysteresis zodat lijn niet krimpt na settle. Gaps later verkleind: locate -12px, filter -26px zodat menu afstand behouden; info-chip -14px up.
  - Up-chip Veeg omhoog voor details: left 78px (42+18+18), top tile-1 (3px up correctie van +2), arrow 5% van rechts (width*0.45, grote stap naar rechts per request).
  - Sideways-chip laatste: middle of tile vertical center, centered horizontal +22px right, `arrow-right` → right yellow triangle, text verkort `Veeg zijwaarts voor volgende camping` (geen `de`), nowrap one-liner 12.5px, 72vw max.
  - Marker-slide logging `MARKER_SLIDE_LOG=true` → `false` (v1.7.174 diagnosis verwijderd).
  - `js/app.js positionHelpItems()` herschreven: desktop rightDesk, mobile rightNearIcon + upShifted + side middle.
  - Version bump 1.7.175→1.7.176.

- v1.7.175 help-overlay right-stack diagonal + top-caret chip (branch detail-sheet): intermediate, rechts offset te groot overlap – fixed in 1.7.176.

- v1.7.174 marker-tap slide remaining nudge fix + distance-aware (branch detail-sheet):
  Issue1 root cause (from [markerSlide] log): `markerTapSlideToCard` finished -> cleared `suppressNextHint` immediately via `clearMarkerSlideFlags()`. Restoring `scroll-snap-type` from `none` to `mandatory` triggers `scroll` -> debounced `onCarouselSettled` 140ms later. That settle called `scheduleCarouselHint()` after suppression already cleared, so hint scheduled 750ms later and played.
  Fix lifecycle: slide no longer clears suppression on finish. New flags `markerSlideExpectSettle` + `markerSlideSuppressTimer` (fallback 1800ms). Flow: `selectCampingOnMobile fromMarkerTap` -> `cancelCarouselHint(false)` (kill pending hint timer) + `cancelMarkerSlide` (cancel active slide) -> `_setPendingMarkerSlide` sets `suppressNextHint=true` + `expectSettle=true` + starts 1800ms fallback timer. `applySnapSideEffects half` starts slide immediately when measurable (continuous). `markerTapSlideToCard` keeps suppression on finish (does NOT clear), sets expectSettle true, finishes -> restores snap -> scroll triggers `scheduleCarouselSettled` -> `onCarouselSettled` now ignores while `markerSlideActive`, and when `expectSettle && suppressNextHint` consumes suppression as "marker-slide settle expected -> no hint", clears timer/flags, returns early with only fit+selection (no hint scheduling). `scheduleCarouselHint()` also bails when slide active OR when suppress+expectSettle (lifecycle awaiting settle). Programmatic scrolls no longer treated as user swipe. Pending hint timer killed at marker-tap entry via `_cancelHint`. Logging added `[markerSlide]` for slide start/jump/finish, onCarouselSettled received/consumed, scheduleHint suppressed/scheduled, flag set/cleared.
  Issue2 distance-aware slide (same scope fromMarkerTap):
    - Computes `curIdx=nearestCarouselIndex()`, `targetIdx=carouselCards().indexOf(target)`, `d=|targetIdx-curIdx|`, `dir=sign(target-targetIdx)`.
    - d=0: no slide (already-active peek).
    - d=1: no jump, animate exactly 1 tile from current to target, 300ms easeOutCubic.
    - d=2,3: no jump, animate directly from current to target, 380ms (d=2), 420ms (d=3).
    - d>3: instant jump auto to `targetIdx-2` if target right (dir>0) or `targetIdx+2` if left, clamped to [0,len-1], never past target, then animate last 2 tiles (or fewer if edge-clamped). Duration 380ms for 2-tile runway, 420ms fallback. Exact final `scrollLeft=target`, snap restored.
  Implementation (js/app.js MOBILE_BOTTOM_SHEET IIFE + selectCampingOnMobile):
    - State extended: `markerSlideExpectSettle`, `markerSlideSuppressTimer`, `MARKER_SLIDE_LOG=true`, `mlog()`.
    - Helpers: `clearMarkerSlideFlags(immediate)`, `scheduleMarkerSlideSuppressTimeout()`, `cancelMarkerSlide()`, `markerTapSlideToCard()` rewritten distance-aware, `cancelCarouselHint` exported as `window.SVR_CANCEL_CAROUSEL_HINT`.
    - `onCarouselSettled()` early ignore when markerSlideActive, consume expected settle.
    - `selectCampingOnMobile` fromMarkerTap: cancel hint+slide, log already-active, pending set with suppression+expectSettle.
    - `window.mobileSheet` API extended `_cancelHint`.
  Logging temporary: `MARKER_SLIDE_LOG=true` – must be set false / removed after verification.
  Version 1.7.174.

- v1.7.173 marker-tap slide replaces carousel-hint (branch detail-sheet): ...

- v1.7.135 filter closing re-opens fav fix (branch detail-sheet, live-verified via ADB CDP ws://localhost:9222):
  Bug: open Favorites (pushState fav) then open Filter (was pushState filter → stack map→fav→filter). Closing filter via history.back() → onpopstate view=favorites re-opens fav sheet – user saw unexpected fav after filter close.
  Fix: **no stacking** of filter/fav history entries. `showFavorites` and `toggle_filters` mobile now check if other overlay open (visual cls) or history state is fav/filters → `replaceState` instead of `pushState`. So fav→filter becomes replace (stack stays map→filter, not map→fav→filter). Filter→fav similarly replace. Also removed async `setTimeout 10ms` for adding .open (was causing race where pending timer re-added fav .open after filter visually replaced it – spinner observed). Now synchronous `classList.add('open')`. Close handlers `hideFilterOverlay`/`hideFavoritesOverlay` do immediate hard clear: `style.transition/transform=''` + `classList.remove('open')` + backdrop hard hide `display:none opacity='' transform=''` if other overlay not open. `closeFilterOverlay`/`closeFavoritesOverlay` visual hide first then `history.back()`, plus `_closingFilter` flag: if old stacked session still exists (map→fav→filter from before fix), onpopstate landing on fav after filter close auto-detects `_closingFilter` and skips fav re-open → does extra `history.back()` to map, clearing backdrop. `backdrop.onclick` reordered to check filter/fav before hard-clearing backdrop. Verified live via `tools/live_check.cjs` and `cdp_eval.cjs` on R3CXB0L4XRK: fav→filter→close → hist view:list bd display:none (no fav). v1.7.129-134 intermediate grey backdrop fixes.

- v1.7.134 grey backdrop live-verified (branch detail-sheet): same as 1.7.135 but without spinner fix.
- v1.7.133 history-stack replaceState patch initial.

- v1.7.128 shared backdrop race fix (branch detail-sheet):
  Root cause was NOT stray transform but history-race: `enableSwipeToClose` did `element.classList.remove('open')` BEFORE calling `closeCallback` → `closeFavoritesOverlay`/`closeFilterOverlay` which did `history.back()` only if `history.state.view === favorites`. But state had already lost `.open`, so `onpopstate` `isAnyOverlayOpen()` check (fav still considered open? No, because class removed early) thought nothing open and left backdrop, OR conversely thought something still open and never hid. Fix: unify flow → swipe handler no longer removes `.open`, only sets `translateY(100%)`; hide is entirely driven by `onpopstate` via `hideFavoritesOverlay`/`hideFilterOverlay` which now ONLY does `classList.remove('open')` + `syncSharedBackdrop()`. `close*Overlay` now first checks `history.state` – if history holds the view, it does `history.back()` and lets popstate do hiding; otherwise calls `hide*` directly. `backdrop.onclick` now checks filter first, then fav, then floating detail close. `openFloating` keeps backdrop cleared on open (no backdrop for full detail sheet). `hideFloatImmediate` and `closeFloating.finishClose` now both call `syncSharedBackdrop()` as single cleanup point. Verified path: fav swipe → fav `open` stays until `history.back()` → `onpopstate` `view=map` → `hideFavoritesOverlay` → `syncSharedBackdrop` → backdrop hidden. Fav→detail→detail swipe → `closeFloating` silentHistory false → history.back to favorites→ then back to map? Actually path: fav hidden visually but history entry kept, detail open pushState view:detail; detail close `history.back()` → onpopstate shows fav still? No, fav already closed via hide. So final `sync` sees no overlay open, hides backdrop.

- v1.7.126-127 shared backdrop fix (branch detail-sheet):
  Previous attempt cleaned transform+opacity but still had early `.open` removal race. Kept for history; see 1.7.128 for final.

- v1.7.125 fav sheet grey bg + swiper arrows (branch detail-sheet):
  1) Favorieten swipe-down left grey bg visible after close: cause `enableSwipeToClose` sets `transform:translateY(100%)` visually then `hideFavoritesOverlay` sets `classList.remove(open)` but leaves inline `translateY(100%)`; also backdrop `display:block`/`.open` stayed if `mobile-detail-sheet.is-open` was present. Fix: in `hideFavoritesOverlay` timeout clear `transform=''` again, and check floating detail `is-open` besides filter/detail before hiding backdrop, clearing both `open` class and `opacity`.
  2) Detail image carousel blue arrows too big: `#detail-container .swiper-button-prev/next` from 30px/15px → 22px/11px (half-ish visual area ~50%), same for `#mobile-detail-scroll`. Keeps white icon on rgba(0,0,0,0.3) circle.

- v1.7.122-123 exposure + regression fix (branch detail-sheet):
  v1.7.122: A+B low: dark keyline + soft shadow to lift yellow triangles off yellow cluster markers. `filter: drop-shadow(0 0 0.9px #005B99) drop-shadow(0 1.5px 1.8px rgba(0,0,0,.32))` on side `::before/::after` and on `.svr-top-caret`. Reuses existing `#005B99` – no new palette. Same 22x10 shape, still `var(--svr-yellow)`.
  v1.7.123: regression: horizontal swipe broke because `overflow-x: clip` + `overflow-y: visible` was used to show top caret outside list. Clip disables scroll. Fix: restore `overflow-x: auto; overflow-y: hidden;` (needed for carousel), keep top reservation `padding:12px 12px 12px` so top triangle at `top:-10px` is **inside** padding and not clipped. Remove `.mobile-sheet-content overflow:visible` override (was added to show triangle, but side carets already rely only on card `overflow:visible`). Now top caret stays inside list padding, visible, no clip, horizontal paging works again.

- v1.7.121 top triangle (branch detail-sheet):
  Derde gele driehoek boven actieve tegel (hint swipe up voor detail). `buildCampingCard` injecteert `<span class="svr-top-caret" aria-hidden="true">` per tegel, absoluut gepositioneerd `top:-10px; left:50%; border-left/right 11px transparent, border-bottom 10px solid var(--svr-yellow)` (22px base, 10px hoog, zelfde als side driehoeken), `pointer-events:none`, center `translateX(-50%)`. Altijd zichtbaar in `body.sheet-half .sheet-item-active`, geen pulse. `measureHalfHeight` ongeraakt: element is absolute, telt niet mee in `card.getBoundingClientRect().height`. Ruimte gemaakt via `body.sheet-half #sheet-list {padding:12px 12px 12px; overflow-x:clip; overflow-y:visible}` (was 0 top) + `body.sheet-half .mobile-sheet-content {overflow:visible}` zodat 10px niet clipped wordt door hidden. Hide waar side triangles hidden: `#favorites-container .camping-card .svr-top-caret`, `body.detail-sheet-open`, `body.sheet-peek`. Reuse `var(--svr-yellow)`, geen nieuwe waarden.

- v1.7.120 detail swipe-up to detail (branch detail-sheet):
  Swipe up op de actieve tegel of op de handgreep/header opent de detailpagina via hetzelfde pad als INFO (zelfde grow-from-tile animatie, history pushState view:detail, svr-nav postMessage). Direction-lock: eerste ~8-10px bepalen h (tile paging, native pan-x) vs v (detail). Horizontaal veegt nooit detail open, verticaal veegt nooit tegels. Diagonaal = dominante as; onduidelijk = niets. Drempel: >=40px omhoog of snel omhoog velY < -0.6 met >=20px, alleen in half-state, geen finger-follow growth, animatie via bestaande `mobileDetailFloat.open`. Op tile.touchstart delay en mv samples 250ms, preventDefault alleen bij v up in half om native scroll niet te blokkeren bij horizontaal. Na swipe `suppressClickUntil` 700ms zodat BEWAAR/ROUTE/KAART/INFO/name niet per ongeluk firen. Handle/header zelfde logica krijgt eigen touch listeners die ook werken wanneer SHEET_STATIC true (onPointerDown blokkeerde eerst, touch handler niet). Swipe down en peek->half blijven ongewijzigd.

- v1.7.118-119 round (branch detail-sheet):
  1. **Detail sheet half verwijderd, alleen full**: `DETAIL_FULL_PROTOTYPE` flag + `computeHalf()` 58vh verwijderd; alleen `computeFull()` die `vh - header - 8 - 12 - safe-area` berekent. CSS `#mobile-detail-sheet` gebruikt nog `--detail-half-h` als legacy var plus nieuwe `--detail-full-h`; hoogte is altijd `vh - header - 8 - 12 - safe`, commentaar boven block verduidelijkt. Map-pan na detail-open (`panInside` in `onOpened`) verwijderd: sheet bedekt de kaart, pannen is ongewenst. Behouden: grow-from-tile clip-path + transform WAAPI animatie 360ms `cubic-bezier(0.32,0.72,0,1)`, `fullyRestoreTile()`, swipe-down via header/content `scrollTop<=2`, back arrow `handleDetailBack()`, Android back, history `view:detail`, `svr-nav` postMessage, openen vanuit favorieten, `computeHalf` alias blijft bestaan voor compat (`computeFull`/`computeDetailSize` toegevoegd in `mobileDetailFloat`).
  2. **Favorieten tiles zelfde look als actieve tile hoofdlijst**: CSS `#favorites-container .camping-card { background:#FFF4CC; outline:2px solid var(--svr-yellow); outline-offset:-2px; border-radius:12px }` en `::before/::after display:none` om carousel-driehoeken te onderdrukken. Hergebruikt bestaande vars `#FFF4CC` (zelfde als `.sheet-item-active` pale yellow) en `var(--svr-yellow)` zonder duplicatie.
  3. **Bug KAART-knop favorieten overlay (mobiel) opgelost**: root cause = `openFavoriteMap` deed op mobiel `hideFavoritesOverlay` + `renderCampingResults(nearest...)` die synchroon eerste-render triggerde (`selectFirstCampingInSheet` selecteerde éérste tegel i.p.v. favoriet) + daarna `focusOnMarker` zonder `mobileSelect` waardoor sheet naar `peek` collapsede en gele pin verloren ging. Daarnaast `window._renderedObjects` bestaat niet, maar `staticCampsites` bevatte favoriet niet als die buiten huidige dataset lag. Fix: `openFavoriteMap` op mobiel nu `renderAroundCamping` → `selectFavAfterRender` die 2× rAF wacht op markerCluster/top10Layer, dan `fitHalfToCard` + `alignCardToTop` + `setSelectedCamping`/`selectCampingOnMobile` + `panInside` met `paddingBottomRight` = sheet-half+24 (bewust alleen hier, detail-sheet-full bedekt kaart dus pan niet nodig). Niet-in-dataset case: `fetch(/api/objects/{id})` + toevoegen aan `staticCampsites`, fallback fake object met `nearestCampingsAround`. History `pushState view:map fromFavorites` blijft zodat back naar favorieten gaat.

- v1.7.111 detail-sheet Phase1 pure container corrections (real-device feedback): content fit overflow hidden clips header, container style tile-exact, close bug fullyRestoreTile, swipe down, regression restored.
- v1.7.110 base: WAAPI clip-path inset() round radius + transform only, z-index 2100 >2000, skeleton immediate name/city then /api/objects/{id}, history/svr-nav/filter/fav intact.

## Status (bijgewerkt t/m v1.7.111 detail-sheet Phase1 pure container corrections)

## Status (bijgewerkt t/m v1.7.108)

**Klaar en op het toestel getest**

- Filters (v1.7.108): de filteropties komen uit `/api/filter-data`, maar de indeling/namen staan hardcoded in `js/app.js` (`POPULAR_FACILITIES`/`FACILITY_GROUPS`). Na de DB-sync van dec 2026 heet `Wintercamping` op svr.nl `Camping hele jaar geopend` (164 campings); die naam is in de populaire lijst gezet. De drie nieuwe API-faciliteiten (`Wasfaciliteiten`, `Hondenfaciliteiten op camping`, `Winkeltje/verkoop (eigen) producten`) zijn in hun groepen gezet, en een automatische subgroep `Overige faciliteiten` toont voortaan eventuele onbekende nieuwe API-namen zodat er geen filter meer stil wegvalt.
- De halve stand (`is-half`, op mobiel de enige stand zolang `SHEET_STATIC = true`) is sinds v1.7.106 een **zwevende tegel direct op de kaart** (v1.7.106): het sheet is transparant zonder titelband, handgreep, bovenlijn of schaduw; de lijst is een horizontale carousel met kaarten van `calc(100vw - 24px)` en een sterkere schaduw. Er is geen count-pill. Alle tegels hebben een statische pale-gele achtergrond (`#FFF4CC`, v1.7.107; niet meer alleen de actieve); de actieve tegel draagt de gele outline met de gele driehoeken als deel van de rand (eerste tegel alleen rechts, daartussen beide, laatste alleen links), en de veeghint pulseert weer op die driehoeken (`carousel-hint`). De actieknoppenstack is niet aangepast en blijft via de bestaande regel `body.sheet-half .map-actions-stack { bottom: calc(var(--sheet-half) + 12px) }` net boven de tegel staan; `--sheet-half` komt uit `measureHalfHeight` (lijst-padding-top + kaart + 12px slack + iOS-safe-area). `SHEET_STATIC = true` blijft de stand op `half` forceren.
- `renderResults` bouwt de eerste getoonde tegel (en de titel + kaartfit) synchroon en de rest van de lijst/markers in stukken via `requestAnimationFrame` (~12 ms-slices, v1.7.104): het sheet opent daardoor met de eerste tegel zichtbaar i.p.v. pas na het bouwen van ~889 tegels + markers. Favorieten worden één keer gelezen (`getFavoriteIds`) i.p.v. per tegel, en de tegel-HTML wordt per stuk gebundeld ingevoegd i.p.v. `insertAdjacentHTML` per tegel. Een nieuwe `renderResults` stopt een lopende in-stukken-bouw via `window.__renderResultsId`. De kaartfit-bounds worden vooraf uit de coördinaten berekend (de latere bouw verlengt ze niet meer). Bij een landfilter is de balk-titel tijdens de bouw voorlopig (`1 camping in …`) en krijgt hij aan het einde van de bouw het exacte aantal. Animatievertraging van het sheet is niet gewijzigd; alleen de eerste paint van de tegel komt eerder.
- Bottom sheet met drie niveaus, Komoot-achtig: balk (hoogte = header minus navigatiebalk, handgreep + aantal campings), tussenstand (gemeten hoogte van een tegel, één camping), volledige lijst.
- Vegen regelt beide richtingen; een snelle veeg verplaatst precies één stand.
- Scrollen werkt in de volle lijst; vegen omlaag vanaf de bovenkant neemt het sheet over.
- Het sheet volgt de header via `top: var(--header-height)` en `height: auto`, dus het sluit altijd aan.
- Detailpagina, filter- en favorieten-overlay staan boven het sheet; de backknop sluit eerst het sheet. De stand van het sheet over een detailpagina heen wordt onthouden (`mobileSheet.rememberState()`) en hersteld in `onpopstate` (`restoreState()`), dus na sluiten van de detail staat het sheet weer op dezelfde stand, inclusief de tussenstand met de geselecteerde camping (`collapse({ keepSelection: true })`).
- Filteren houdt de zoekopdracht aan i.p.v. het veld te wissen (afwijking t.o.v. B en de andere varianten). Dat geldt ook voor 'Wis filters' (`resetFilters`) en voor het weghalen van één filterchip (`removeFilterByGuid`): de plaatsnaam blijft staan.
- `#list-container` wordt op mobiel niet meer gebruikt; `renderResults` vult `#sheet-list`.
- `/api/filter-data` wordt **niet meer bij de start** opgehaald (de oude achtergrond-prefetch na 1,5s is verwijderd, v1.7.73): `fetchFilterData` laadt pas bij het eerste openen van het filterpaneel (`toggle_filters`) en cachet de respons in `localStorage['svrc_filter_data_cache']` met `{version, fetchedAt, data}`, 24 uur TTL (`loadFilterData`). Verlopen cache + netwerkfout valt terug op de oude cachedata. `performSearch` haalt de filterdata alsnog binnen als er actieve chips zijn maar de `_filterLookup` nog niet is opgebouwd. Niet terugdraaien: dit scheelt ~27k D1 `rows_read` per appstart.
- `API_BASE` (`js/config.js`): productie op elke host, behalve op `localhost`/`127.0.0.1`, waar `localStorage['svrc_api_base']` (indien gezet) of de constante `LOCAL_DEV_API_BASE` (leeg = productie) een lokale Worker kan aanwijzen. Zo raakt lokaal testen de productie-D1 niet meer per ongeluk.
- Marker-tap op mobiel (Fase 5): het sheet gaat naar 'half' en toont de **lijsttegel** van de aangeraakte camping (`data-camping-id` + `.sheet-item-active`, tegen de header aan gescrolld in `#sheet-list`). De balk-titel blijft het aantal campings. Op de marker staat een gele pin (inline SVG, SVR-geel `#FDCC01` met donkerblauwe rand; de oude ring + blauwe gloed zijn vervangen, v1.7.70), en de kaart schuift met `panInside` zodat de marker boven het sheet blijft. Op mobiel wordt **geen popup** meer getoond; desktop houdt de popup. De highlight wordt gereset zodra het sheet onder 'half' komt (vegen naar beneden), bij een tweede tik op dezelfde marker (afwisselen: de gele pin weg, het kaartje niet meer oplicht en het sheet gaat terug naar de balk) en bij nieuwe resultaten. Bij verder vegen naar 'vol' blijft de tegel in beeld: `applySnap('vol')` zet de scrollTop dan niet op 0 maar lijmt de geselecteerde tegel aan de bovenkant.
- De hoogte van de tussenstand wordt na een marker-tap gemeten: `mobileSheet.fitHalfToCard(card)` zet `--sheet-half` op handgreep + header + padding + de hoogte van díe ene tegel, zodat er nooit een stuk van de volgende tegel onder zichtbaar is. De CSS-waarde (150px) is alleen de terugvalwaarde. Bij 'half' is er geen backdrop meer, want die maakte de kaart donker.
- De Android-backknop herlaadde de pagina na een plaatszoekopdracht, waardoor de zoekplaats uit het zoekveld verdween. Oorzaak: de eerste terugdruk wordt door het sheet opgeconsumeerd zonder dat er een history-entry voor in de plaats komt; de lijst is dan opgescheept en de volgende druk herlaadt. Opgelost doordat `performSearch` op mobiel een entry met `__svrSearch` erbij pusht (bij herhaald zoeken/filteren dezelfde entry vervangen, zodat de stapel niet groeit).
- De knop ''naar boven'' (#scroll_top_btn, chevron) was op mobiel alleen nuttig in 'vol' (>300px gescrold); hij is in v1.7.109 verwijderd. Bij statisch sheet (`SHEET_STATIC=true`) kon 'vol' nooit bereikt worden; hij verscheen hooguit als artefact van de oude `view:'list'`-history-entry. Desktop valt terug op `#toggleView` (chevron-up) >300px.
- De balk op mobiel toont na een zoekopdracht hoeveel campings er echt in de buurt liggen: `relevantCampingLabel` (stralen 15/25/50/100 km, stap naar een grotere straal zodra er minder dan 5 binnen zitten). Alleen de tekst in de balk verandert; de lijst en de kaart tonen bewust alle resultaten, die binnen een straal van de API tot 500 km kunnen liggen. Bij de initiële lading (geen zoekopdracht) blijft het kale aantal staan: `renderResults(..., { showRelevance: false })`. Uitzondering sinds v1.7.93: een landfilter zonder plaatszoekopdracht (`opts.countries` in `renderResults`, alleen gezet als er geen `placeName` is; `filterParamsFromGuids` verzamelt alle aangevinkte landen in `countries`, `country` is de comma-join daarvan) toont `<aantal> campings in <land>` in de balk i.p.v. een straalbereik rond het NL-/gebruikerscentrum (dat gaf bv. 'Geen campings binnen 100 km' bij Portugal), fittet de kaart op alle resultaten van het land (bounds uit `shown`, zonder centrum-punt) en laat `performSearch` de rode centrum-pin weglaten/verwijderen. Meerdere landen tegelijk aanvinken werkt sinds v1.7.94: de API neemt comma-gescheiden `country=` als unie (live geverifieerd: `Frankrijk,Portugal` = 164, faciliteiten snijden daar gewoon overheen), de balk toont dan bv. '164 campings in Frankrijk en Portugal'. Met plaatsnaam erbij blijft het bestaande relevantiegedrag gelden; de API negeert lat/lng/radius sowieso zodra `country` meekomt (live geverifieerd: `radius=10` geeft nog steeds alle 144 Franse campings), dus de resultaatset verandert hierdoor niet.
- De balk op mobiel is niet meer 74px vast, maar precies zo hoog als de app-header (zoekveld + statusbalk) **minus** de Android-navigatiebalk, zodat balk + navigatiebalk optellen tot dezelfde hoogte als de header bovenaan (v1.7.43). `syncPeekHeight` in de sheet-IIFE rekent dit uit en zet `--sheet-peek` als px-waarde, tussen 44 en 74px. Twee valkuilen: (1) `--sheet-half` en `--sheet-peek` moeten **px** blijven, want `halfHeight()`/`peekHeight()` lezen ze met `parseFloat` en een `calc()` levert daar `NaN` op; (2) `env(safe-area-inset-bottom)` is hier niet bruikbaar — in de geïnstalleerde PWA is dat 36px terwijl er 48px navigatiebalk zichtbaar is. `syncPeekHeight` haalt de balk daarom uit `window.screen.height - window.innerHeight`, met een overdracht als er een toetsenbord openstaat (anders beweegt de balk mee). De headerhoogte komt uit een onzichtbaar meetelement op `<html>`, niet op `<body>`, want `body.has-filters` overschrijft `--header-height` daar.
- 'Toepassen' in het filterpaneel sloot het paneel niet na een eerste tik op mobiel: het vroege return in `onpopstate` (sheet dichtdrukken) overtrof de tak die het filteroverlay sluit. Opgelost door de overlays daar ook te sluiten, en door `closeFilterOverlay` eerst visueel te sluiten en pas daarna `history.back()` te doen.


**Niet doorgezet**

- **Fase 4** — de lijst filteren op het zichtbare kaartgebied bij `map.on('moveend')`. In v1.7.14 gebouwd, maar na testen op de telefoon verwijderd in v1.7.15: het aantal in de balk (`410 van 889 campings`) blijkt voor een gebruiker onverklaarbaar, zeker omdat een deel van de campings in clusters op de kaart zit. De lijst toont weer alle zoekresultaten. Moet dit later terug, dan is `map.getBounds()` + sortering op `map.distance` naar het midden het uitgangspunt, maar dan met een duidelijker label (bijv. "410 campings in beeld") of een eigen knop.


**Ongetest gebleven** (alleen statisch gecontroleerd, geen browser beschikbaar)

- Zoeken op **campingnaam** op mobiel (v1.7.41). `renderCampingResults(matches, { campingName: true })` had twee routes: meerdere matches gingen gewoon door `renderResults` (sheet werkte dus), maar bij **één** match ging het via de recursie naar `nearestCampingsAround` + `focusOnMarker`, en dat opende een popup — die bestaat op mobiel niet meer sinds Fase 5. Mobiel zag dus alleen een ingezoomde kaart met een sheet op de balk met "10 campings" en zonder te weten welke camping de match was. Nu geeft `renderCampingResults` op mobiel `{ mobileSelect: true }` mee aan `focusOnMarker`, dat dan `selectCampingOnMobile` aanroept: het sheet gaat naar 'half' met de tegel van de match, de marker krijgt de gele pin en de kaart schuift met `panInside` (dus zonder inzoomen, tenzij de marker echt buiten beeld ligt). Bij `mobileSelect` wordt `applyState({view:'map'})` overgeslagen, want die klapt het sheet eerst dicht terwijl het direct weer opent.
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
- Leaflet 1.9.4 + Leaflet.markercluster, `crossOrigin: true` op tileLayer
- Backend: `https://svr-backend.e60-manuels.workers.dev`
- Desktop: `isDesktopView()` = breedte ≥1024 én liggend (`window.innerWidth >= 1024 && innerHeight < innerWidth`), split-screen kaart 60% / lijst 40%, popup bij marker-tap
- Mobiel: kaart altijd zichtbaar, lijst in bottom sheet `#mobile-sheet/#sheet-list`; floating sheets `#mobile-detail-sheet`, `#mobile-favorites-sheet`, `#mobile-filter-sheet` delen `.mobile-float-sheet` (yellow border, no backdrop), één footer-regel `.mobile-float-sheet .mfs-footer .action-btn` 28px/10px/600 uppercase
- Shared origin `e60manuels.github.io`: B en C delen origin → cache-prefix `svr-pwa-c-*` vs `svr-pwa-b-*`, LS-namespace `svrc_*` (favorieten-key moet gescheiden blijven voor merge/publish samen)
- Z-index mobiel: header 1000, acties 2000, sheet 900, backdrop 850, overlays 9995, banner 9999

### Service Worker / Cache (v1.7.172+)
- App cache `svr-pwa-c-vX`, tile cache `svr-pwa-c-tiles-v2` (CORS, geen opaque), max 600 entries FIFO via `trimTileCache()`
- Tiles: `tile.openstreetmap.org` fetch `{mode:'cors'}`, alleen `response.ok && type cors/basic` cachen, fallback plain fetch niet cachen
- Activate: delete oude `svr-pwa-c-v*`, delete `svr-pwa-c-tiles` (opaque 155 entries), trim tiles-v2
- API: `/api/*` + `/api/images/*` network-only, nooit cachen; foto's komen live uit API
- Update-route: `index.html` `updateViaCache:'none'` + `controllerchange`-reload + `version.json`-probe; `?v=` assets network-first

### Branches & Publishing
- `detail-sheet` = werkbranch, GitHub Pages moet `detail-sheet / (root)` zijn (https://e60manuels.github.io/SVRpwaC/)
- `feature/mobile-bottom-sheet` = oudere non-floating state (v1.7.109), `main` = nog ouder; niet deployen tenzij expliciet
- Nooit pushen naar `SVRpwa-backend`, nooit force-push, nooit `main` mergen/pushen zonder expliciet OK
- Versie: `bump-version.ps1` synct `js/config.js`, `js/app.js:3`, `js/pwa_install.js`, `sw.js CACHE_NAME`, `index.html ?v=`, `version.json`

### Local test workflow
```bash
python -m http.server 8001 --bind 0.0.0.0   # 0.0.0.0 nodig voor adb usb-tunnel, niet --bind localhost
adb reverse tcp:8001 tcp:8001               # na elke USB-reconnect herhalen
adb forward tcp:9222 localabstract:chrome_devtools_remote
```
Phone: `http://localhost:8001/`. Na branch-switch: sitegegevens wissen voor `localhost:8001` (Chrome ⋮ → Site-instellingen → Gegevens wissen / `chrome://inspect` → Clear storage) + hard reload, anders oude SW/app-cache toont floating terwijl je non-floating test. Versie check via help-overlay `v1.7.x`.

### Never commit
`sheet-movement-reference.md`, `*.fixed`, `tools/cdp_*.js`, `tools/probe*.js`, `tools/cdp_probe.py`, `storage_report*.json`, `screenshots/`, `svrpwac-inventaris/` – zie `.gitignore`.

---

## Building and Running

```bash
python -m http.server 8001 --bind 0.0.0.0   # 0.0.0.0 is nodig voor de usb-tunnel
```

Open daarna `http://localhost:8001`.

- **Lokale map:** `C:\Users\emanu\AndroidStudioProjects\SVRpwaC`
- **Git remote:** `origin` = https://github.com/e60manuels/SVRpwaC.git; nooit pushen naar `SVRpwa-backend`
- **Productie:** GitHub Pages `detail-sheet / (root)` https://e60manuels.github.io/SVRpwaC/ – permanente URL; `.nojekyll` laat Jekyll bestanden ongemoeid
- **Deploy:** push naar `detail-sheet`

> Let op: B op 8000, C op 8001. Lokaal gescheiden origin, maar op `github.io` zelfde origin → `svrc_*` + `svr-pwa-c-*` prefix nodig.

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
| `is-peek` | `--sheet-peek` (JS, 44–74px) | handgreep + titel met aantal campings (laagste stand; volledig verbergen bestaat niet meer, v1.7.82) |
| `is-half` | `--sheet-half` (terugval 150px, anders gemeten) | zwevende statisch pale-gele tegel direct op de kaart (geen band/handgreep; kaartje + 12px slack) |
| `is-vol` | `top` tot `bottom: 0` | de volle lijst |

Het sheet heeft **geen `--sheet-full`**: `height: auto` met `top: var(--header-height)` en `bottom: 0`. Zo volgt het de header automatisch en kan de hoogte niet uitlopen op een oude waarde. De bovenzijde van het sheet draagt dezelfde blauwe lijn als de onderrand van de hero-header (`3px solid rgb(1, 139, 211)` op `#mobile-sheet`); strak van rand tot rand (bovenhoeken recht, sinds v1.7.102). Het headerlogo is sinds v1.7.83 het nieuwe liggende SVR-logo (`icons/logo-svr-DolVLS-h.svg`, 40px hoog op mobiel, `width:auto`); de oude `svr_2018.png` staat nog in de repo maar wordt niet meer gebruikt/gecached. De padding rond de tegel in het sheet is bewust asymmetrisch (v1.7.84): boven de tegel 6px (list `padding-top`), binnen de tegel `.card-body` 7px boven/onder (alleen in `#sheet-list`, desktop-lijst houdt 10px), en onder de tegel 12px slack in `measureHalfHeight` — meer dan boven, omdat de Android-navigatiebalk de onderste strook (deels) afdekt. Op iOS komt daar sinds v1.7.91 de gemeten `env(safe-area-inset-bottom)` bij (34px op een iPhone met notch, via een meetprobe naast `peekProbe`): iOS heeft geen navigatiebalk, dus met alleen 12px vielen de onderste tegelhoeken in de afgeronde schermhoeken en onder de home-indicator. Bewust iOS-only (`IS_IOS` in de sheet-IIFE): op Android leest die env 36px terwijl de balk 48px afdekt, dus daar blijft de getunede 12px staan. De actieknoppenstack volgt via `--sheet-half` automatisch mee. De lijst vult `.mobile-sheet-content` sinds v1.7.92 via flex (`flex: 1 1 auto; min-height: 0` op `#sheet-list`, en `.mobile-sheet-content` is zelf een flexkolom met dezelfde grijze achtergrond) in plaats van `height: 100%`: Safari lost percentagehoogtes van kinderen van een flex-item niet altijd op, waardoor de grijze lijstachtergrond op iOS bij de tegel eindigde en het wit van het sheet eronder zichtbaar werd (boven de tegel klopte het wel, omdat dat deel nog binnen de lijst viel). De halve stand is hierdoor ~6px lager dan met 10/10/8. De help-overlay verankert zijn bubbels sinds v1.7.85 runtime aan de werkelijke knoppen (`positionHelpItems` bij `showHelp`, opnieuw na een sheet-settle zolang de overlay openstaat) i.p.v. vaste pixelposities in HTML/CSS; de verouderde bubbel 'Wissel tussen Lijst en Kaart weergave' is verwijderd (die knop bestaat op mobiel niet meer). Sinds v1.7.86: de zoekbalk-bubbel staat aan de linker schermrand met de pijl op het veldmidden, de info-bubbel hangt 22px onder de zoekbalk-bubbel met een korte 24px-pijl, en er is een sheet-chip ('Veeg zijwaarts voor de volgende camping') die alleen in `half` zichtbaar is, gecentreerd net boven de tegel met een pijl naar beneden op de tegel. Kleurenschema sinds v1.7.96 (bewust als 'optie A' neergezet; optie B — titel als witte pil op de gele band — is in v1.7.97/98 geprobeerd en in v1.7.99 teruggedraaid, optie A is de voorkeur, C nog niet gebouwd): de sheetband (`.mobile-sheet-header`) is SVR-geel zoals de hero-header, de titel staat in donkerblauw `#005B99` (leesbaarder op geel dan `--svr-blue`), de handgreep is `rgba(0,91,153,.35)`, de lijstachtergrond is warm grijs `#F7F2E7` (op `.mobile-sheet-content` én `#sheet-list`), de tegel in het sheet is wit met 12px radius en zachtere schaduw (`0 2px 8px rgba(0,0,0,.12)`, alleen `#sheet-list .camping-card` — desktop-lijst houdt 8px/`0 1px 3px`), en de actieve tegel heeft een pale-gele tint `#FFF4CC` i.p.v. het oude pale-blauw; de gele outline en driehoeken zijn bewust ongewijzigd gebleven, zodat ze één doorlopende vorm blijven.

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
- In 'half' is `#sheet-list` een horizontale scroll-snapcarousel (`body.sheet-half` in `local_style.css`): swipe links/rechts pagineert tegel voor tegel door de gerenderde kaarten (niet alleen de relevantie-subset in de balktekst), de sheet blijft op half-hoogte. Bij settle (`scrollend`/debounce) synct `syncMobileSelectionForCard` de selectie: gele pin verhuist, tegel gehighlight, `fitHalfToCard` hermeten, kaart schuift alleen met `panInside` als de marker onder het sheet zou vallen (`window.__pagingPanGuard`). Geen pijltjes/positie-indicator in de header (bewust verwijderd, v1.7.69). In 'vol' is de lijst weer verticaal; `applySnap('vol')` lijnt de actieve tegel aan de bovenkant. Fase 2: horizontale veeg op het fotogebied van een tegel moet straks alleen foto's scrollen (zie commentaar bij de scrollend-handler in de sheet-IIFE).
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

Gebruik dus **`obj.properties.name`**, **`obj.properties.city`**, **`obj.geometry.coordinates[1]=lat` / `[0]=lng`**. Er is géén `obj.naam/stad/lat/lng`.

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
- Maak de kleinste wijziging die de aanvraag oplost; vervang een nauwe aanvraag nooit door een breed generiek mechanisme (bv. "cache alle GETs"); als de voor de hand liggende oplossing breder is dan de aanvraag, vraag eerst om bevestiging.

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

In **v1.6.9** is de `version.json`-pobe geport (commit `9b09028`): bij opstart wordt de serverversie vergeleken met `window.SVR_PWA_VERSION`; bij mismatch → toast + automatische reload, onafhankelijk van de SW-update-timing en de Fastly-CDN-edge. Betrouwbaarheid aangescherpt in v1.7.97 na een S24 die de nieuwe versie niet oppakte: versie-assets (`?v=`) zijn network-first in `sw.js` (cache-first met `ignoreSearch` serveerde na verse HTML nog de oude JS/CSS tot de SW-cyclus rond was), de `controllerchange`-listener staat altijd aan met een `hadController`-guard tegen de eerste-installatie-reload, de versiepobe begrenst het herladen tot één keer per minuut per doelversie i.p.v. een sessievlag die een mislukte poging tot retries blokkeerde, en `pageshow` met `persisted` (BFCache/recents-hervatting op Android) forceert een verse load zodat updatecheck en probe überhaupt lopen.

In **v1.6.14** (geport uit hoofd-PWA v0.2.89) zijn de tablet-layoutfixes overgenomen (commit `402c9a8`):
- `manifest.json`: `"orientation": "portrait"` verwijderd — geïnstalleerde PWA draait nu vrij mee, zodat tablets liggend de desktop 2-pane-view krijgen (telefoons behouden de portrait-UX via `#portrait-lock`).
- `js/app.js`: mobiele overlay-media-query (`#svr-filter-overlay`/`#svr-favorites-overlay`) verruimd van `max-width: 767px` naar `@media (max-width: 1023px), (orientation: portrait)` — geen unstyled gat meer op 768–1023px (bv. 1280×800-tablet in portrait).

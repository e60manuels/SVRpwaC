# Sheet movement reference (v1.7.84)

Verbatim excerpts for reference only — this file is not loaded by the app.
Line numbers refer to the source files at extraction time. Regenerated after WAAPI settle (v1.7.81) and collapsed removal (v1.7.82).

## js/app.js — // [SECTION: MOBILE_BOTTOM_SHEET] (from line 1228)

### Snap order + state (lines 1247-1256)
```js
    const SNAP_ORDER = ['peek', 'half', 'vol'];
    // Geen backdrop bij 'half': die lag over de hele kaart en maakte die
    // donker zodra het sheet omhoog kwam. Alleen bij de volledig openstaande
    // lijst is een dimming nuttig, want dan is de lijst het scherm.
    const BACKDROP_SNAPS = ['vol'];

    let state = 'peek';           // huidige snap (op desktop onzichtbaar via CSS)
    let lastOpenSnap = 'peek';    // onthouden voor herstel na detail
    let stateBeforePanel = null;  // stand voor een detail-/filterpaneel
    let stateBeforePanelCard = null;  // actieve tegel van voor het paneel
```

### Perf logger ?perf=1 (lines 1258-1295)
```js
    // --- Perf-logger (alleen met ?perf=1): meet rond het loslaten de langste
    // taak, de tijd tot het eerste bewogen frame en gemiste frames tijdens
    // het settelen. Het resultaat van de laatste settle staat in
    // window.__sheetPerf en wordt als '[sheet-perf]' gelogd.
    const perfEnabled = /[?&]perf=1(?:&|$)/.test(window.location.search || '');
    const perfLongTasks = [];
    if (perfEnabled && typeof PerformanceObserver !== 'undefined') {
        try {
            new PerformanceObserver(function (list) {
                list.getEntries().forEach(function (e) {
                    perfLongTasks.push({ start: e.startTime, duration: e.duration });
                });
            }).observe({ type: 'longtask', buffered: false });
        } catch (err) { /* geen longtask-ondersteuning */ }
    }
    let perfRecord = null;
    function perfFinish() {
        if (!perfEnabled || !perfRecord) return;
        const endT = performance.now();
        const fromT = perfRecord.upT || perfRecord.startT;
        let longest = 0;
        perfLongTasks.forEach(function (t) {
            if (t.start + t.duration > fromT && t.start < endT) longest = Math.max(longest, t.duration);
        });
        const rec = {
            snap: perfRecord.snap,
            velocity: Math.round(perfRecord.velocity * 100) / 100,
            distancePx: Math.round(perfRecord.distancePx),
            durationMs: Math.round(perfRecord.duration),
            syncTaskMs: perfRecord.syncTaskMs !== null ? Math.round(perfRecord.syncTaskMs * 10) / 10 : null,
            firstFrameMs: perfRecord.firstMovedT !== null ? Math.round(perfRecord.firstMovedT - fromT) : null,
            frames: perfRecord.frames,
            droppedFrames: perfRecord.droppedFrames,
            longestTaskMs: Math.round(longest)
        };
        window.__sheetPerf = rec;
        console.info('[sheet-perf]', rec);
        perfRecord = null;
```

### measureSnapPoints / translateFor / measureHalfHeight (lines 1371-1404)
```js

    // Enige bron voor de snap-px'en: Ã©Ã©n keer vers meten per loslaat-/snap-
    // beslissing. translateFor en snapFromTranslate lezen allebei hieruit,
    // zodat er geen gedupliceerde formules met oude (stale) waarden zijn.
    function measureSnapPoints() {
        const h = sheetHeight();
        return {
            h: h,
            peek: Math.max(0, h - peekHeight()),
            half: Math.max(0, h - halfHeight()),
            vol: 0
        };
    }

    function translateFor(snap) {
        const p = measureSnapPoints();
        return (snap in p) ? p[snap] : p.peek;
    }

    function snapOrderIndex(snap) {
        return SNAP_ORDER.indexOf(snap);
    }

    // Hoogte die hoort bij precies Ã©Ã©n kaartje (zelfde formule als
    // fitHalfToCard), maar zonder de CSS-variabele te schrijven: puur meten,
    // zodat het doel vÃ³Ã³r de animatie bekend is. Null als niet te meten.
    function measureHalfHeight(card) {
        const content = sheet.querySelector('.mobile-sheet-content');
        if (!content || !card) return null;
        const padTop = parseFloat(getComputedStyle(listEl).paddingTop) || 0;
        const cardH = card.getBoundingClientRect().height;
        if (!cardH) return null;
        // +12 onder de tegel: bewust meer dan de padding boven de tegel,
        // omdat de Android-navigatiebalk het onderste deel afdekt.
        return Math.round(content.offsetTop + padTop + cardH + 12);
    }
```

### WAAPI settle: settleTiming + startSettleAnimation (lines 1406-1501)
```js
    // --- Settle via de Web Animations API (compositor-gedreven) ---
    // De animatie start synchroon in dezelfde taak als de pointerup en
    // bezit de transform daarna; de inline transform blijft bevroren tot
    // de animatie klaar is. Alle neveneffecten (selectie, kaartpan, scroll-
    // writes) draaien pas in animation.finished (zie applySnap).
    let settleAnimation = null;
    let settleGeneration = 0;

    function cancelSettle() {
        settleGeneration += 1;
        if (settleAnimation) {
            try { settleAnimation.cancel(); } catch (err) { /* al klaar */ }
            settleAnimation = null;
        }
        perfRecord = null;
    }

    // Duur/easing zo kiezen dat de beginsnelheid van de animatie gelijk is
    // aan de loslaatsnelheid: voor cubic-bezier geldt op t=0 een helling van
    // y1/x1, dus beginsnelheid = (afstand/duur) * (y1/x1). Alleen als de
    // vinger al richting het doel bewoog; bij (bijna) stilstaan of bewegen
    // weg van het doel een rustige ease-out vanaf ~0 beginnen.
    function settleTiming(distancePx, velocity, travelSign) {
        const D = Math.max(1, Math.abs(distancePx));
        const vAlong = (velocity || 0) * travelSign;
        let duration = Math.max(200, Math.min(560, 170 + D * 0.42));
        let x1 = 0.3, y1 = 0.08, x2 = 0.4, y2 = 1;
        if (vAlong > 0.03) {
            const u = Math.min(1.5, vAlong);
            let ratio = (u * duration) / D;
            if (ratio > 3.2) { duration = Math.max(160, Math.min(650, (D * 3.2) / u)); ratio = 3.2; }
            else if (ratio < 0.35) { duration = Math.max(duration, Math.min(650, (D * 0.35) / u)); ratio = 0.35; }
            x1 = 0.25; y1 = ratio * x1; x2 = 0.55; y2 = 1;
        }
        return { duration: Math.round(duration), easing: 'cubic-bezier(' + x1 + ',' + y1 + ',' + x2 + ',' + y2 + ')' };
    }

    function computedTranslateY() {
        const cs = getComputedStyle(sheet).transform;
        if (!cs || cs === 'none') return null;
        const parts = cs.match(/matrix(?:3d)?\(([^)]+)\)/);
        if (!parts) return null;
        const v = parts[1].split(',');
        const n = parseFloat(v[cs.startsWith('matrix3d') ? 13 : 5]);
        return isNaN(n) ? null : n;
    }

    function startSettleAnimation(fromPx, targetPx, velocity, info, onDone) {
        cancelSettle();
        const generation = settleGeneration;
        const distance = targetPx - fromPx;
        const timing = prefersReducedMotion()
            ? { duration: 0, easing: 'linear' }
            : settleTiming(distance, velocity, Math.sign(distance) || 1);
        const anim = sheet.animate([
            { transform: 'translateY(' + fromPx + 'px)' },
            { transform: 'translateY(' + targetPx + 'px)' }
        ], { duration: timing.duration, easing: timing.easing, fill: 'forwards' });
        settleAnimation = anim;
        currentTranslate = targetPx;

        if (perfEnabled) {
            perfRecord = {
                startT: performance.now(), upT: info.upT || null, snap: info.snap,
                velocity: velocity || 0, distancePx: Math.abs(distance), duration: timing.duration,
                syncTaskMs: null, firstMovedT: null, frames: 0, droppedFrames: 0, lastFrameT: 0
            };
            const rec = perfRecord;
            const sample = function (t) {
                if (generation !== settleGeneration || settleAnimation !== anim) return;
                const ty = computedTranslateY();
                if (ty !== null) {
                    if (rec.firstMovedT === null && Math.abs(ty - fromPx) > 0.5) rec.firstMovedT = t;
                    if (rec.lastFrameT) {
                        const d = t - rec.lastFrameT;
                        if (d > 34) rec.droppedFrames += Math.max(0, Math.round(d / 16.7) - 1);
                    }
                    rec.frames += 1;
                    rec.lastFrameT = t;
                }
                requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        }

        anim.finished.then(function () {
            if (generation !== settleGeneration || settleAnimation !== anim) return;
            settleAnimation = null;
            try { anim.cancel(); } catch (err) { /* al weg */ }
            sheet.style.transform = '';
            sheet.classList.remove('is-dragging');
            perfFinish();
            if (onDone) onDone();
        }).catch(function () { /* geannuleerd door een nieuwe sleep */ });
        return anim;
    }
```

### renderedTranslateY (lines 1503-1517)
```js
    function renderedTranslateY() {
        // Tijdens een WAAPI-settle is de berekende waarde de animatiewaarde
        // (de bevroren inline transform telt dan niet meer mee).
        if (settleAnimation) {
            const fromAnim = computedTranslateY();
            if (fromAnim !== null) return fromAnim;
        }
        const inline = sheet.style.transform;
        if (inline) {
            const m = inline.match(/translateY\((-?[\d.]+)px\)/);
            if (m) return parseFloat(m[1]);
        }
        return computedTranslateY();
    }

```

### applySnap — measure + start animation synchronously (lines 1519-1565)
```js
    // Volgorde is bewust: (1) doel vers meten, (2) animatie synchroon
    // starten (zelfde taak als de pointerup), (3) alle neveneffecten pas
    // na animation.finished in applySnapSideEffects. Zo kan er geen syn-
    // chrone werk meer tussen pointerup en het eerste bewogen frame staan.
    function applySnap(snap, opts) {
        const options = opts || {};
        if (snapOrderIndex(snap) < 0) snap = 'peek';
        const syncStartT = options.perfStartT || performance.now();
        const fromPx = renderedTranslateY();
        const points = options._points || measureSnapPoints();
        let targetPx = points[snap];
        let halfCard = null;
        if (snap === 'half' && listEl) {
            halfCard = listEl.querySelector('.sheet-item-active') || firstVisibleCard();
            const measured = halfCard ? measureHalfHeight(halfCard) : null;
            if (measured) targetPx = Math.max(0, points.h - measured);
        }
        state = snap;

        const animate = !options.silent && fromPx !== null && Math.abs(targetPx - fromPx) > 1;
        if (animate) {
            // Inline transform bevroren laten staan; de WAAPI-animatie neemt
            // hem in dezelfde taak over. Klasse wisselen mag nu al: de
            // animatie overschrijft de transform tot ze klaar is.
            sheet.classList.add('is-dragging');
            sheet.style.transform = 'translateY(' + fromPx + 'px)';
            sheet.classList.remove('is-peek', 'is-half', 'is-vol');
            sheet.classList.add('is-' + snap);
            sheet.setAttribute('aria-hidden', 'false');
            startSettleAnimation(fromPx, targetPx, options.velocity || 0,
                { snap: snap, upT: options.perfStartT || null },
                function () { applySnapSideEffects(snap, options, halfCard); });
            if (perfRecord) perfRecord.syncTaskMs = performance.now() - syncStartT;
            return;
        }

        cancelSettle();
        sheet.classList.remove('is-peek', 'is-half', 'is-vol');
        sheet.classList.add('is-' + snap);
        sheet.setAttribute('aria-hidden', 'false');
        sheet.style.transform = '';
        sheet.classList.remove('is-dragging');
        currentTranslate = targetPx;
        applySnapSideEffects(snap, options, halfCard);
    }

    // Alle neveneffecten: pas aanroepen als de sheet stilstaat (direct bij
```

### applySnapSideEffects — deferred to animation.finished (lines 1567-1653)
```js
    function applySnapSideEffects(snap, options, halfCard) {
        options = options || {};
        // Zodra het sheet niet meer in de tussenstand staat, is de
        // geselecteerde camping niet meer zichtbaar en hoort de highlight
        // weg. Anders blijft er een gele pin op de kaart staan zonder context.
        // Uitzondering: bij het openen van een paneel (detail/filter) zakt het
        // sheet naar 'peek' terwijl de gebruiker er straks gewoon mee
        // verdergaat, dus dan blijft de selectie staan (keepSelection).
        if (!options.keepSelection && snap === 'peek' &&
            typeof window.clearSelectedCamping === 'function') {
            window.clearSelectedCamping();
        }

        lastOpenSnap = snap;

        const backdropOn = BACKDROP_SNAPS.indexOf(snap) !== -1;
        if (backdrop) backdrop.classList.toggle('is-visible', backdropOn);

        document.body.classList.toggle('sheet-peek', snap === 'peek');

        // De locatieknop (huidige positie) is Ã©Ã©n van de actieknoppen en
        // staat altijd in de stack, ook in 'half' en 'vol'. De stack volgt
        // de sheetstand (zie .map-actions-stack in local_style.css).
        if (!isDesktopView() && typeof window.jQuery === 'function') {
            window.jQuery('#locateBtn').show();
        }
        document.body.classList.toggle('sheet-half', snap === 'half');
        document.body.classList.toggle('sheet-vol', snap === 'vol');

        // De knop 'naar boven' heeft alleen nut als de lijst echt openstaat.
        // Bij het omlaag vegen vanuit 'half' of 'vol' moet hij dus meteen
        // verdwijnen, ook al is de lijst nog ver naar beneden gescrolld.
        if (!isDesktopView() && typeof window.jQuery === 'function') {
            const topBtn = window.jQuery('#scroll_top_btn');
            if (snap === 'vol') topBtn.toggle(!!(listEl && listEl.scrollTop > 300));
            else topBtn.removeClass('visible').hide();
        }

        if (!options.silent) {
            if (window.logDebug) logDebug('Sheet: ' + snap);
        }

        // De volle lijst begint normaal bovenaan. Anders sta je bij het
        // openen van 'vol' al halverwege een lijst die nog naar boven
        // moet, wat het terugvegen naar de kaart onnodig lastig maakt.
        // Uitzondering: is er een camping geselecteerd (marker-tap), dan
        // moet die blijven staan â€” anders verliest de gebruiker hem zodra
        // hij verder omhoog veegt.
        if (snap === 'vol' && listEl) {
            let activeCard = listEl.querySelector('.sheet-item-active');
            if (!activeCard) {
                // Selectie was gewist (via 'peek'): herstel hem
                // voor de eerst zichtbare tegel, zodat er in de volle lijst
                // ook altijd precies Ã©Ã©n tegel gemarkeerd is.
                const card = firstVisibleCard();
                if (card && typeof window.syncMobileSelectionForCard === 'function') {
                    window.syncMobileSelectionForCard(card);
                    activeCard = listEl.querySelector('.sheet-item-active');
                }
            }
            if (activeCard) alignCardToTop(activeCard);
            else if (listEl.scrollTop > 0) listEl.scrollTop = 0;
        }

        if (snap === 'half' && listEl) {
            const card = (halfCard && halfCard.isConnected ? halfCard : null) ||
                listEl.querySelector('.sheet-item-active') || firstVisibleCard();
            if (card && card.isConnected) {
                // Altijd een actieve tegel in de tussenstand: de selectie
                // voor deze tegel opnieuw vastzetten (gele pin + rand +
                // driehoeken). Zonder dit kwam de rand pas terug na de
                // eerste horizontale veeg, omdat alleen de settle-handler
                // de selectie bijwerkte. In 'peek' blijft de selectie bewust
                // gewist (lijst onzichtbaar, geen pin).
                if (typeof window.syncMobileSelectionForCard === 'function') {
                    window.syncMobileSelectionForCard(card);
                }
                fitHalfToCard(card);
                syncCarouselToCard(card, false);
            }
            scheduleCarouselHint();
        } else {
            cancelCarouselHint(false);
        }
        updateListTouchAction();
    }

```

### fitHalfToCard (lines 1664-1671)
```js
    // ene kaartje uitvalt (lange naam = twee regels). De waarde wordt op
    // :root gezet, zodat de CSS-transform, de snap-drempels en de
    // panInside-padding allemaal dezelfde waarde gebruiken.
    function fitHalfToCard(card) {
        const px = measureHalfHeight(card);
        if (!px) return;
        document.documentElement.style.setProperty('--sheet-half', px + 'px');
    }
```

### onPointerDown (lines 1999-2038)
```js
    function onPointerDown(e) {
        if (isDesktopView()) return;
        // Alleen primaire knop/touch; rechtermuis etc. negeren
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        // Niet starten vanaf de knoppen in de header
        if (e.target.closest && e.target.closest('.sheet-btn')) return;

        const fromList = !!(e.target.closest && e.target.closest('#sheet-list'));
        dragFromList = fromList;

        // Vanaf de lijst geldt: alleen slepen als de lijst bovenaan staat.
        // Anders scrolt de lijst zelf en kaapt de browser de beweging af
        // (touch-action: pan-y), waarna pointercancel volgt.
        dragAllowed = !fromList || listEl.scrollTop <= 0;
        if (!dragAllowed) return;

        const rendered = renderedTranslateY();
        const interruptedSettle = !!settleAnimation;
        if (interruptedSettle) cancelSettle();
        dragFrozen = rendered !== null;
        if (dragFrozen) {
            sheet.classList.add('is-dragging');
            sheet.style.transform = 'translateY(' + rendered + 'px)';
        }
        fitHalfToVisibleCard();
        dragging = false;
        startY = e.clientY;
        startX = e.clientX;
        lastDelta = 0;
        pointerId = e.pointerId;
        velSamples = [];
        lastMoveT = performance.now();
        dragHeight = sheetHeight();
        startTranslate = rendered !== null ? rendered : translateFor(state);
        currentTranslate = startTranslate;

        window.addEventListener('pointermove', onPointerMove, { passive: false });
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerUp);
    }
```

### onPointerMove — finger tracking, clamped at peek (lines 2044-2087)
```js
    function onPointerMove(e) {
        if (pointerId !== null && e.pointerId !== pointerId) return;

        const now = performance.now();
        velSamples.push([now, e.clientY]);
        while (velSamples.length && now - velSamples[0][0] > 300) velSamples.shift();
        lastMoveT = now;

        const dy = e.clientY - startY;
        const dx = e.clientX - startX;
        lastDelta = dy;

        if (!dragging && state === 'half' && dragFromList && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
            pointerId = null;
            if (dragFrozen) applySnap(state);
            dragFrozen = false;
            return;
        }

        if (!dragging) {
            if (Math.abs(dy) < 4) return;          // drempel: pas na 4px starten
            if (!canStartDrag()) return;            // lijst mag zelf scrollen
            dragging = true;
            sheet.classList.add('is-dragging');
            try { sheet.setPointerCapture(pointerId); } catch (err) { /* noop */ }
        }

        if (e.cancelable) e.preventDefault();

        const h = dragHeight || sheetHeight();
        let next = startTranslate + dy;
        // Niet verder dan volledig open (vol) of de balk (peek): de laagste
        // stand is de balk zelf, volledig verbergen kan niet meer.
        const maxTranslate = Math.max(0, h - peekHeight());
        next = Math.max(0, Math.min(maxTranslate, next));
        currentTranslate = next;
        if (!dragFrame) {
            dragFrame = requestAnimationFrame(function () {
                dragFrame = 0;
                sheet.style.transform = 'translateY(' + currentTranslate + 'px)';
            });
```

### snapFromTranslate — target stop on release (lines 2091-2120)
```js
    function snapFromTranslate(translate, points) {
        const p = points || measureSnapPoints();
        if (p.h <= 0) return 'peek';

        // Drempels liggen midden tussen de opeenvolgende standen, niet op
        // vaste percentages van het scherm. Anders spring je door de korte
        // balkstand heen, want die is nauwelijks 6% van het scherm hoog.
        const midPeekHalf = (p.peek + p.half) / 2;
        const midHalfVol = (p.half + p.vol) / 2;

        // Een snelle veeg verplaatst precies Ã©Ã©n stand, zoals bij Komoot:
        // omhoog Ã©Ã©n niveau verder, omlaag Ã©Ã©n niveau terug. Zo komt een
        // stevige veeg nooit ineens op de volle lijst of helemaal dicht
        // uit, maar volgt hij altijd de vinger.
        if (Math.abs(lastDelta) > 40) {
            const current = snapOrderIndex(state);
            if (lastDelta < 0) {
                return SNAP_ORDER[Math.min(SNAP_ORDER.length - 1, current + 1)];
            }
            return SNAP_ORDER[Math.max(0, current - 1)];
        }

        if (translate >= midPeekHalf) return 'peek';
        if (translate >= midHalfVol) return 'half';
        return 'vol';
    }

    // Loslaatsnelheid (px/ms, translateY-richting): helling over de laatste
    // 100ms aan move-samples tot het laatste move-moment, ook als de up
    // daarna nog even op zich liet wachten. Stond de vinger >150ms stil
```

### estimateReleaseVelocity + onPointerUp (lines 2122-2171)
```js
    function estimateReleaseVelocity(upTime, upY) {
        if (!velSamples.length) return 0;
        const lastMove = velSamples[velSamples.length - 1];
        if (upTime - lastMove[0] > 150 && (upY === null || upY === lastMove[1])) return 0;
        const samples = velSamples.slice();
        if (upY !== null && upY !== lastMove[1]) samples.push([upTime, upY]);
        const last = samples[samples.length - 1];
        const windowStart = last[0] - 100;
        let first = last;
        for (let i = 0; i < samples.length; i++) {
            if (samples[i][0] >= windowStart) { first = samples[i]; break; }
        }
        const span = last[0] - first[0];
        if (span < 20) return 0;
        return Math.max(-1.5, Math.min(1.5, (last[1] - first[1]) / span));
    }

    function onPointerUp(e) {
        if (pointerId !== null && e.pointerId !== pointerId) return;

        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);

        if (!dragging) {
            pointerId = null;
            // Tik zonder sleep: een bij pointerdown bevroren beweging alsnog
            // naar de stand laten afmaken (en de inline transform opruimen).
            if (dragFrozen) applySnap(state);
            dragFrozen = false;
            return;
        }

        dragging = false;
        if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = 0; }
        sheet.style.transform = 'translateY(' + currentTranslate + 'px)';
        try { sheet.releasePointerCapture(pointerId); } catch (err) { /* noop */ }
        pointerId = null;
        dragFrozen = false;

        // Doel + snelheid bepalen en de animatie in dÃ©ze taak starten.
        // applySnap doet verder niets synchroons meer: neveneffecten lopen
        // pas na animation.finished.
        const upT = performance.now();
        const upY = (typeof e.clientY === 'number') ? e.clientY : null;
        const releaseVel = estimateReleaseVelocity(upT, upY);
        const points = measureSnapPoints();
        const targetSnap = snapFromTranslate(currentTranslate, points);
        applySnap(targetSnap, { velocity: releaseVel, perfStartT: upT, _points: points });
    }
```

### Drag listener registration (lines 2173-2181)
```js
    handle.addEventListener('pointerdown', onPointerDown);
    header.addEventListener('pointerdown', onPointerDown);
    // Vanaf de lijst alleen starten als de lijst bovenaan staat
    listEl.addEventListener('pointerdown', onPointerDown);
    listEl.addEventListener('scroll', updateListTouchAction, { passive: true });
    listEl.addEventListener('scroll', scheduleCarouselSettled, { passive: true });
    // Fase 2: een horizontale veeg op het foto-carrouselgebied moet straks alleen
    // de foto's scrollen; overal elders op de tegel juist de tegels pagineren.
    listEl.addEventListener('scrollend', onCarouselSettled);
```

## css/local_style.css — #mobile-sheet (lines 1098-1145)
```css
    #mobile-sheet {
        display: flex;
        flex-direction: column;
        position: fixed;
        left: 0;
        right: 0;
        /* Het sheet volgt de header via zijn bovenrand in plaats van via een
           berekende hoogte. Zo sluit het altijd exact aan, ook wanneer de
           header groeit door een filter of een statusbalk: er is geen
           aftrekking meer die op een oude waarde kan uitlopen. */
        top: var(--header-height);
        bottom: 0;
        height: auto;
        background: #fff;
        border-radius: 16px 16px 0 0;
        box-shadow: 0 -4px 20px rgba(0, 0, 0, 0.18);
        z-index: var(--sheet-z);
        transform: translateY(calc(100% - var(--sheet-peek)));
        transition: transform 0.28s cubic-bezier(0.32, 0.72, 0, 1), top 0.3s ease;
        will-change: transform;
        overscroll-behavior: contain;
        visibility: hidden;
    }

    /* touch-action: none staat NIET op het sheet zelf: die eigenschap
       geldt voor alle descendants, waardoor de lijst nooit zou kunnen
       scrollen. Alleen de greepzones (handgreep en header) sluiten
       native panning uit; de lijst zelf mag scrollen. */
    .mobile-sheet-handle,
    .mobile-sheet-header {
        touch-action: none;
    }

    #mobile-sheet.is-dragging {
        transition: none;
    }

    #mobile-sheet.is-peek { transform: translateY(calc(100% - var(--sheet-peek))); }
    #mobile-sheet.is-half { transform: translateY(calc(100% - var(--sheet-half))); }
    #mobile-sheet.is-vol  { transform: translateY(0); }

    /* Eenmalige intro-animatie is bewust verwijderd: bij een balk van 56px
   is een zwaai nogal misplaatst. Het sheet nodigt nu alleen uit om omhoog
   te vegen, net als bij Komoot. */

    #mobile-sheet { visibility: visible; }

    .mobile-sheet-handle {
```



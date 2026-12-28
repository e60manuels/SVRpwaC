// VERSION COUNTER - UPDATE THIS WITH EACH COMMIT FOR VISIBILITY
// VERSION COUNTER - geef de juiste versie door (config.js overschrijft dit later)
window.SVR_PWA_VERSION = "1.7.231"; // Increment this number with each commit

// In-memory cache voor detail-pagina's (voorkomt herhaalde cross-origin fetch)
window._detailCache = {};

// Tablet/desktop-detectie voor de two-view PWA:
// - Rechtop (portrait) of smal scherm  => mobiele view (fullscreen, toggle).
// - Liggend (landscape) EN breed >= 1024px => desktop view (kaart links, lijst rechts).
// Een breedte van 1024px scheidt een 10"-tablet in landscape (>=1024px) van een
// brede telefoon in landscape (max ~950px CSS), die dus de mobiele view houdt.
function isDesktopView() {
    return window.innerWidth >= 1024 && window.innerHeight < window.innerWidth;
}

// Normaliseer zoektekst: kleine letters, diakritiek weg, aanhalingstekens
// genormaliseerd, meerdere spaties ingedikt. Letters die niet onder NFD
// uiteenvallen (ß, æ, œ, ø, ł, đ, ð, þ — veelvoorkomend in buitenlandse
// namen) worden apart naar hun basisvorm gevouwen, zodat bv. "kralovec"
// ook "královec", "gross" ook "groß" en "lodz" ook "łódź" vindt.
function normalizeSearchText(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/ß/g, 'ss')
        .replace(/æ/g, 'ae')
        .replace(/œ/g, 'oe')
        .replace(/ø/g, 'o')
        .replace(/ł/g, 'l')
        .replace(/đ/g, 'd')
        .replace(/ð/g, 'd')
        .replace(/þ/g, 'th')
        .replace(/[‘’`´]/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

// Zoekt campingnamen in de (eenmalig opgebouwde) lokale dataset en retourneert
// de campings gesorteerd op relevantie (0=naam start met zoekterm, 1=een woord
// start ermee, 2=zoekterm komt er elders in voor). Werkt ook offline.
function getCampingNameMatches(q) {
    const index = window.campingSearchIndex;
    if (!Array.isArray(index)) return [];

    const query = normalizeSearchText(q);
    if (!query) return [];

    const matches = [];
    for (let i = 0; i < index.length; i++) {
        const entry = index[i];
        if (!entry.name || !entry.n.includes(query)) continue;

        let rank = 2;
        if (entry.n.startsWith(query)) {
            rank = 0;
        } else if (entry.n.split(/\s+/).some(word => word.startsWith(query))) {
            rank = 1;
        }
        matches.push({ camping: entry.camping, name: entry.name, rank });
    }

    return matches
        .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, 'nl'))
        .map(x => x.camping);
}

// [SECTION: INITIALIZATION]
(function () {
    // Typewriter effect for splash screen (now using CSS class)
    function typewriterEffect(elementId, text) {
        const targetElement = document.getElementById(elementId);
        if (!targetElement) return;

        targetElement.textContent = text;
        targetElement.classList.remove('typewriter');
        void targetElement.offsetWidth; // Force reflow to restart animation
        targetElement.classList.add('typewriter');
    }
    window.typewriterEffect = typewriterEffect; // Expose globally

    if (window.SVR_FILTER_OVERLAY_INJECTED) return;
    window.SVR_FILTER_OVERLAY_INJECTED = true;

    // Static data storage - The SINGLE SOURCE OF TRUTH for markers and filters
    window.staticCampsites = null;
    window.filterCategories = {}; // id -> category_name

    // Flag to track if we already have some data on screen
    window.hasDataOnScreen = false;

    // Zoekintentie na klik op een suggestie ('camping' of 'place'), zodat
    // performSearch weet welk type de gebruiker bedoelde.
    window._searchIntent = null;

    // Introduce a flag to control PWA prompt visibility after help overlay interaction
    window.shouldShowPWAAfterHelp = false; // Initialize the flag

    // --- DEBUG LOGGING ---
    function logDebug(msg) {
        console.log(`[v${window.SVR_PWA_VERSION}] ${msg}`);
    }
    window.logDebug = logDebug;
    logDebug("SVR PWA v2.5 Start");

    // --- DATA LOADING LOGIC ---
    function getCookie(name) {
        const match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/([.$?*|{}()[\]\\\/+^])/g, '\\$1') + '=([^;]*)'));
        return match ? decodeURIComponent(match[1]) : '';
    }

    window.fetchCampingObjects = async function(sLat, sLng, options) {
        const opts = options || {};
        // Bouw de API URL op basis van geo/search/filters cookies
        const params = [];

        // Bepaalde het zoekcentrum: expliciet meegegeven centrum heeft voorrang,
        // anders de geo_ cookie (zoals in de statische frontend), anders Nederland.
        let useLat = sLat, useLng = sLng, useRadius = 500;
        if ((useLat === null || useLat === undefined) && (useLng === null || useLng === undefined)) {
            const geoCookie = getCookie('geo_info');
            let geo = null;
            try { geo = JSON.parse(geoCookie); } catch (e) {}
            if (geo && geo.lat && geo.lon) {
                useLat = parseFloat(geo.lat); useLng = parseFloat(geo.lon);
                useRadius = geo.country_code === 'nl' ? 30 : 150;
            } else {
                useLat = 52.1326; useLng = 5.2913;
            }
        }
        if (typeof useLat !== 'number' || typeof useLng !== 'number') { useLat = 52.1326; useLng = 5.2913; }

        // opts.noGeo: geen lat/lng/radius meesturen (wereldwijde naam-zoek
        // op de server, i.p.v. de cirkel rond het zoekcentrum).
        if (!opts.noGeo) params.push('lat=' + useLat, 'lng=' + useLng, 'radius=' + useRadius);

        if ('search' in opts) {
            if (opts.search) params.push('search=' + encodeURIComponent(opts.search));
        } else {
            const searchFree = getCookie('search_free');
            if (searchFree) {
                try {
                    const sf = JSON.parse(searchFree);
                    if (Array.isArray(sf) && sf.length > 0 && sf[0]) params.push('search=' + encodeURIComponent(sf[0]));
                } catch (e) {}
            }
        }

        // Filters: guids in currentFilters vertalen naar API params
        // (opts.ignoreFilters: ook negeren als er chips actief zijn, voor
        // de server-naamzoek als terugval naast de lokale index).
        if (!opts.ignoreFilters) {
            const p = window.filterParamsFromGuids ? window.filterParamsFromGuids(window.currentFilters || []) : { country: null, countries: [], facilities: [], tarcatLaag: [], tarcatHoog: [] };
            if (p.countries && p.countries.length) params.push('country=' + encodeURIComponent(p.countries.join(',')));
            else if (p.country) params.push('country=' + encodeURIComponent(p.country));
            if (p.facilities && p.facilities.length > 0) params.push('facilities=' + encodeURIComponent(p.facilities.join(',')));
            if (p.tarcatLaag && p.tarcatLaag.length > 0) params.push('tarcat_laag=' + encodeURIComponent(p.tarcatLaag.join(',')));
            if (p.tarcatHoog && p.tarcatHoog.length > 0) params.push('tarcat_hoog=' + encodeURIComponent(p.tarcatHoog.join(',')));
        }

        let url = (window.API_BASE || 'https://svr-backend.e60-manuels.workers.dev') + '/api/map-objects?';
        url += params.join('&');

        logDebug('API laden: ' + url);
        const res = await fetch(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const raw = data.objects || [];

        // Map naar het formaat dat renderResults verwacht
        return raw.map(obj => {
            const coords = obj.geometry.coordinates;
            const lat = coords[1], lng = coords[0];
            return {
                id: obj.id,
                geometry: { coordinates: [lng, lat] },
                properties: {
                    name: obj.properties.name,
                    adres: obj.properties.adres || null,
                    address: obj.properties.adres || null,
                    city: obj.properties.city || '',
                    type_camping: parseInt(obj.properties.type_camping) || 0,
                    first_image: obj.properties.first_image || null,
                    lat: lat,
                    lng: lng
                },
                distM: calculateDistance(useLat, useLng, lat, lng)
            };
        });
    };

    window.loadStaticCampsites = async function() {
        performance.mark('data-load-start');
        try {
            // Plaats de rode punaise direct op de startlocatie (Nederland)
            const startLat = 52.1326, startLng = 5.2913;
            if (centerMarker) map.removeLayer(centerMarker);
            centerMarker = L.marker([startLat, startLng], { 
                icon: L.divIcon({ 
                    className: 'search-marker', 
                    html: '<i class="fa-solid fa-map-pin" style="color:#c0392b;font-size:30px;"></i>', 
                    iconSize:[30,30], 
                    iconAnchor:[15,30] 
                }),
                zIndexOffset: 2000 
            }).addTo(map);

            logDebug("Laden van campingdata via API (Unified Delivery)...");
            const objects = await window.fetchCampingObjects(startLat, startLng);
            objects.sort((a, b) => a.distM - b.distM);
            window.staticCampsites = objects;

            // Eenmalig opgebouwde zoekindex voor campingnamen (i.p.v. bij elke
            // toetsaanslag alle campings opnieuw te normaliseren).
            window.campingSearchIndex = objects
                .filter(o => o && o.id && o.properties && o.properties.name)
                .map(o => ({
                    camping: o,
                    name: String(o.properties.name).trim(),
                    n: normalizeSearchText(o.properties.name)
                }));

            // Direct renderen (gebruik skipFitBounds om verspringen te voorkomen bij start)
            window.skipFitBounds = true;
            renderResults(objects, startLat, startLng, { showRelevance: false });
            window.skipFitBounds = false;
            
            window.hasDataOnScreen = true;
            logDebug(`Campingdata geladen en gerenderd: ${objects.length} campings.`);
            return true;
        } catch (e) {
            logDebug("Static Data Fout: " + e.message);
        } finally {
            performance.mark('data-load-end');
            performance.measure('Unified Data Loading', 'data-load-start', 'data-load-end');
        }
        return false;
    };

    // [SECTION: CSV_SEARCH_LOGIC]
    window.allLocations = [];
    async function loadLocations() {
        try {
            const res = await fetch('assets/Woonplaatsen_in_Nederland.csv');
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const text = await res.text();
            const lines = text.split('\n');
            window.allLocations = lines.slice(1).map(line => {
                const parts = line.split(';');
                if (parts.length >= 2) return { name: parts[0].trim(), province: parts[1].trim() };
                return null;
            }).filter(l => l && l.name);
            logDebug("CSV OK: " + window.allLocations.length);
        } catch (e) { logDebug("CSV Fout: " + e.message); }
    }
    loadLocations();

    window.getSuggestionsLocal = function(q) {
        const queryLower = normalizeSearchText(q);
        if (!queryLower) return [];

        // Plaatsnamen zijn primair in de zoekhulp; campingnamen vullen daarna de
        // resterende plekken (eindafkap op 10 via de combine-rule hieronder).

        const placeSuggestions = window.allLocations
            .filter(l => {
                const name = normalizeSearchText(l.name);
                return name.startsWith(queryLower) ||
                       name.includes(" " + queryLower);
            })
            .slice(0, 7)
            .map(l => ({
                type: 'place',
                label: `${l.name} (${l.province})`,
                value: l.name,
                province: l.province
            }));

        const campingSuggestions = getCampingNameMatches(q)
            .slice(0, 10)
            .map(o => ({
                type: 'camping',
                label: String(o.properties.name || '').trim() + (o.properties.city ? ` (${o.properties.city})` : ''),
                value: String(o.properties.name || '').trim(),
                id: o.id,
                camping: o
            }));

        // Combineer: plaatsen eerst, campings als aanvulling (max 10).
        return [...placeSuggestions, ...campingSuggestions].slice(0, 10);
    };

    window.findLocalCampingMatches = function(q) {
        return getCampingNameMatches(q);
    };

    // Server-terugval voor de zoekhulp: de lokale campingindex dekt alleen
    // de startlading (500 km rond Nederland-centrum), dus campings daar-
    // buiten (bv. chantegril op 777 km) komen nooit in de suggesties voor.
    // /api/objects zonder lat/lng zoekt wereldwijd op naam/plaats en geeft
    // maximaal 12 resultaten; de uitkomst wordt per zoekterm gecachet.
    const serverSuggestionCache = {};
    window.fetchServerCampingSuggestions = async function(q) {
        const query = String(q || '').trim();
        if (query.length < 3) return [];
        const cacheKey = normalizeSearchText(query);
        if (serverSuggestionCache[cacheKey]) return serverSuggestionCache[cacheKey];
        try {
            const apiBase = window.API_BASE || 'https://svr-backend.e60-manuels.workers.dev';
            const res = await fetch(apiBase + '/api/objects?search=' + encodeURIComponent(query) + '&page=0');
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            const suggestions = (data.objects || [])
                .filter(o => o && o.id && o.properties && o.properties.name && o.geometry && o.geometry.coordinates)
                .map(o => {
                    const coords = o.geometry.coordinates;
                    const camping = {
                        id: o.id,
                        geometry: { coordinates: [coords[0], coords[1]] },
                        properties: {
                            name: o.properties.name,
                            adres: o.properties.adres || null,
                            address: o.properties.adres || null,
                            city: o.properties.city || '',
                            type_camping: parseInt(o.properties.type_camping) || 0,
                            lat: coords[1],
                            lng: coords[0]
                        },
                        distM: 0
                    };
                    return {
                        type: 'camping',
                        label: String(o.properties.name || '').trim() + (o.properties.city ? ` (${o.properties.city})` : ''),
                        value: String(o.properties.name || '').trim(),
                        id: o.id,
                        camping: camping
                    };
                });
            serverSuggestionCache[cacheKey] = suggestions;
            return suggestions;
        } catch (e) {
            return [];
        }
    };

    // Voeg campings toe aan de lokale zoekindex (zonder duplicaten), zodat
    // een eenmaal via de server gevonden omgeving daarna lokaal vindbaar is.
    function mergeCampingIntoSearchIndex(campings) {
        if (!Array.isArray(window.campingSearchIndex)) window.campingSearchIndex = [];
        const known = new Set(window.campingSearchIndex.map(e => e.camping && e.camping.id));
        (campings || []).forEach(o => {
            if (!o || !o.id || !o.properties || !o.properties.name || known.has(o.id)) return;
            window.campingSearchIndex.push({
                camping: o,
                name: String(o.properties.name).trim(),
                n: normalizeSearchText(o.properties.name)
            });
            known.add(o.id);
        });
    }

    // Eenmalige globale terugval: alle campings in één keer ophalen en in
    // de (accent-gevouwen) lokale index mergen. Nodig voor zoektermen die
    // lokaal én op de server missen — de server-LIKE is teken-exact, dus
    // "kralovec" vindt "královec" daar niet. Wordt alleen bij zo'n misser
    // aangeroepen en hooguit één keer per sessie uitgevoerd (promise
    // gecached; bij een netwerkfout mag de volgende misser het opnieuw
    // proberen). Daarna is elke camping lokaal accent-ongevoelig vindbaar.
    let globalCampingIndexPromise = null;
    window.ensureGlobalCampingIndex = function() {
        if (!globalCampingIndexPromise) {
            globalCampingIndexPromise = (async function() {
                const objects = await window.fetchCampingObjects(null, null, { noGeo: true, ignoreFilters: true });
                mergeCampingIntoSearchIndex(objects);
                return objects;
            })();
            globalCampingIndexPromise.catch(function() { globalCampingIndexPromise = null; });
        }
        return globalCampingIndexPromise;
    };

    // Zorg dat de omgeving van één gezochte camping geladen is: render-
    // CampingResults neemt bij één match de 10 dichtstbijzijnde campings
    // uit window.staticCampsites, dus een match van buiten de huidige
    // lading (bv. via de server gevonden) heeft eerst zijn eigen buurt
    // nodig — anders toont de kaart de dichtstbijzijnde NL-campings.
    window.ensureCampingNeighbourhood = async function(match) {
        if (!match || !match.id || !match.geometry || !match.geometry.coordinates) return match;
        const current = Array.isArray(window.staticCampsites) ? window.staticCampsites : [];
        const existing = current.find(o => o && o.id === match.id);
        if (existing) return existing;
        try {
            const lat = match.geometry.coordinates[1];
            const lng = match.geometry.coordinates[0];
            const objects = await window.fetchCampingObjects(lat, lng);
            if (objects && objects.length > 0) {
                window.staticCampsites = objects;
                mergeCampingIntoSearchIndex(objects);
                return objects.find(o => o && o.id === match.id) || match;
            }
        } catch (e) {
            logDebug("Buurt laden rond camping-match mislukt: " + e.message);
        }
        return match;
    };

    window.getCoordinatesWeb = async function(place) {
        const provinceMatch = place.match(/\(([^)]+)\)\s*$/);
        const province = provinceMatch ? provinceMatch[1].trim() : null;
        const locationName = place.includes(" (") ? place.split(" (")[0] : place;
        try {
            let query = locationName;
            const isLocal = window.allLocations.some(l => l.name.toLowerCase() === locationName.toLowerCase());
            if (isLocal && !locationName.includes(",")) {
                query = province ? `${locationName}, ${province}, Nederland` : `${locationName}, Nederland`;
            }

            const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&q=${encodeURIComponent(query)}&limit=8`;
            logDebug(`Fetching coordinates for "${query}" via Worker proxy.`);
            const contents = await fetchWithRetry(nominatimUrl);
            const data = JSON.parse(contents);
            if (data && data.length > 0) {
                const wanted = normalizeSearchText(locationName.split(",")[0]);
                const namesOf = (r) => [r.name, r.display_name ? r.display_name.split(",")[0] : null,
                    r.address && (r.address.city || r.address.town || r.address.village || r.address.municipality || r.address.hamlet)]
                    .filter(Boolean).map(normalizeSearchText);
                let best = data.find(r => namesOf(r).includes(wanted) &&
                    (!province || !r.address || !r.address.state || normalizeSearchText(r.address.state) === normalizeSearchText(province)));
                if (!best) best = data.find(r => namesOf(r).includes(wanted));
                if (!best) best = data[0];
                return { latitude: parseFloat(best.lat), longitude: parseFloat(best.lon) };
            }
        } catch (e) { logDebug("Geocode Fout: " + e.message); }
        return null;
    };

    // [SECTION: NETWORK_PROXY]
    window.proxyUrl = function(url, provider = 'ao') {
        if (provider === 'ao') return "https://api.allorigins.win/get?url=" + encodeURIComponent(url);
        return "https://corsproxy.io/?" + encodeURIComponent(url);
    }

    async function fetchWithRetry(url) {
        logDebug("Fetch (direct): " + url);
        try {
            const res = await fetch(url, { headers: { 'Accept': 'application/json, text/html' } });
            if (!res.ok) {
                const errorText = await res.text();
                throw new Error(`HTTP error! Status: ${res.status}, Response: ${errorText}`);
            }
            return await res.text();
        } catch (e) {
            logDebug("Fetch mislukt: " + e.message);
            return "";
        }
    }    window.fetchWithRetry = fetchWithRetry;

    window.openNavHelper = function(lat, lng, nameEnc) {
        try {
            const name = decodeURIComponent(escape(window.atob(nameEnc)));
            const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
            window.open(url, '_blank');
        } catch(e) { logDebug("Nav Fout: " + e.message); }
    };

    const css = `
        #svr-filter-backdrop { position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.5); z-index: 1400; display: none; opacity: 0; transition: opacity 0.3s ease; }
        #svr-filter-backdrop.open { display: block; opacity: 1; }
        
        /* MOBILE STYLES (default)
           Dek alle niet-desktop viewports: <=1023px (o.a. 768-1023px tablets die
           vóór de two-view-breakpoint-wijziging desktop waren) én rechtop
           (portrait, ook >=1024px). */
        @media (max-width: 1023px), (orientation: portrait) {
            #svr-filter-overlay, #svr-favorites-overlay {
                position: fixed; bottom: 0; left: 0; width: 100%; height: 90vh;
                background-color: #f0f0f0; z-index: 9995; display: flex; flex-direction: column;
                box-sizing: border-box; transform: translateY(100%); transition: transform 0.4s cubic-bezier(0.25, 0.1, 0.25, 1);
                border-top-left-radius: 12px; border-top-right-radius: 12px; box-shadow: 0 -2px 10px rgba(0,0,0,0.1);
            }
            #svr-filter-overlay.open, #svr-favorites-overlay.open { transform: translateY(0); }
            /* On mobile the OLD favorites overlay is hidden – we use #mobile-favorites-sheet (.mobile-float-sheet) instead */
            #svr-favorites-overlay { visibility: hidden; }
            #svr-favorites-overlay.open { visibility: visible; }
            @media (max-width: 1023px), (orientation: portrait) {
              /* When new float is active, old fav overlay stays hidden to avoid double backdrop */
              body.fav-float-active #svr-favorites-overlay { display: none !important; }
            }
            .svr-overlay-header { 
                background-color: #f0f0f0; 
                padding: 8px 15px 12px 15px; 
                display: flex; 
                flex-direction: row;
                align-items: center; 
                justify-content: space-between;
                border-top-left-radius: 12px;
                border-top-right-radius: 12px;
                cursor: ns-resize; 
            }
            .svr-overlay-header > div:first-child {
                display: none !important;
            }
            .svr-overlay-title { 
                margin: 0;
                text-align: left;
                flex: 1;
            }
            .svr-overlay-close {
                width: 32px; 
                height: 32px; 
                background: transparent;
                border-radius: 50%; 
                display: flex; 
                align-items: center;
                justify-content: center; 
                cursor: pointer; 
                color: #333;
                flex-shrink: 0;
            }
        }

        /* SHARED STYLES (Both Mobile & Desktop) */
        .svr-overlay-title { font-size: 1.2rem; font-weight: bold; margin: 0; color: #008AD3; font-family: 'Befalow', sans-serif; text-align: left; }
        #svr-filter-overlay-content, #svr-favorites-overlay-content { flex-grow: 1; overflow-y: auto; width: 100%; background-color: #f0f0f0; padding: 15px; box-sizing: border-box; scroll-behavior: smooth; }
        #active-filters-holder { background: #FDCC01; border-radius: 12px; padding: 12px 15px; margin-bottom: 15px; display: none; box-sizing: border-box; width: 100%; position: sticky; top: 0; z-index: 100; }
        .active-filter-tag { display: inline-flex; align-items: center; background: white; padding: 4px 10px; border-radius: 15px; margin: 4px; font-size: 12px; font-weight: bold; color: #008AD3; border: 1px solid #ddd; }
        .filter-section-card { background: white; border-radius: 12px; margin-bottom: 10px; box-shadow: 0 2px 5px rgba(0,0,0,0.05); overflow: visible !important; }
        .filter-section-header { 
            padding: 12px 15px; 
            background: #FDCC01; 
            display: flex; 
            justify-content: space-between; 
            align-items: center; 
            cursor: pointer; 
            position: sticky; 
            top: calc(var(--filters-height, 0px) - 15px); 
            z-index: 10; 
        }
        .filter-section-header h4 { margin: 0; font-size: 22px; color: #333; font-family: 'Befalow', sans-serif; }
        .filter-section-body { padding: 0 15px; display: none; }
        .filter-section-body.show { display: block; padding-bottom: 10px; }
        .svr-overlay-footer { padding: 12px 15px; border-top: 1px solid #ddd; display: flex; gap: 15px; background: #f0f0f0; }
        .svr-footer-btn { flex: 1; height: 40px; border-radius: 20px; font-size: 0.9rem; font-weight: bold; border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; }
        #svr-filter-apply-btn { background-color: #FDCC01; color: #333; }
        #svr-filter-reset-btn { background-color: white; color: #c0392b; border: 1px solid #ddd; }
        #svr-favorites-reset-btn { background-color: white; color: #c0392b; border: 1px solid #ddd; }
        .filter-item { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid #f9f9f9; }
        
        /* Filter Sub-Dropdown Styles */
        .filter-sub-toggle { 
            padding: 10px 0; border-bottom: 1px solid #f9f9f9; cursor: pointer; 
            display: flex; justify-content: space-between; align-items: center; 
            font-size: 15px; color: #333; 
        }
        .filter-sub-toggle i { transition: transform 0.3s ease; color: #008AD3; }
        .filter-sub-toggle.active i { transform: rotate(90deg); }
        .filter-sub-content { display: none; padding-left: 20px; background: #fafafa; }
        .filter-sub-content.show { display: block; }
        
        .filters-nav-container {
            position: relative; /* Ensure positioning context for absolute children */
            display: flex; /* Make it a flex container */
            align-items: center; /* Vertically center content */
            overflow: hidden; /* Hide overflowing content, especially for scrolling chips */
            width: 100%; /* Take full width of parent */
            height: 36px; /* Explicitly set height */
        }
        
        .active-filters-bar {
            position: relative; /* Positioning context for arrows */
            flex: 1; /* Ensure it takes all available horizontal space */
            height: 100%; /* Take full height of parent */
            overflow-x: auto; /* Re-enable */
            white-space: nowrap; /* Re-enable */
            padding: 0 40px; /* Space for arrows */
            box-sizing: border-box;
            display: flex;
            align-items: center;
            scrollbar-width: none;
            scroll-behavior: smooth;
        }

        .filter-nav-arrow {
            position: absolute;
            top: 50%;
            transform: translateY(-50%);
            background: rgba(255, 255, 255, 0.8);
            border: none;
            padding: 0 5px;
            cursor: pointer;
            height: 100%; /* Take full height of active-filters-bar */
            display: flex;
            align-items: center;
            z-index: 1;
            font-size: 1.2rem;
            color: var(--svr-blue);
            opacity: 0;
            transition: opacity 0.2s;
        }
        .filter-nav-arrow.visible {
            opacity: 1;
        }
        .filter-nav-arrow.left {
            left: 0;
            border-right: 1px solid rgba(0,0,0,0.1);
        }
        .filter-nav-arrow.right {
            right: 0;
            border-left: 1px solid rgba(0,0,0,0.1);
        }

        /* DESKTOP SPECIFIC (min-width: 1024px && landscape) */
        @media (min-width: 1024px) and (orientation: landscape) {
            #svr-filter-overlay, #svr-favorites-overlay { 
                display: flex; flex-direction: column; background-color: #f0f0f0; 
                border-radius: 0; transform: none !important; transition: none !important;
                overflow: hidden;
            }
            .svr-overlay-header { 
                background-color: var(--svr-yellow) !important; padding: 15px 20px; 
                display: flex !important; flex-direction: row !important; 
                align-items: center; justify-content: space-between; 
                border-bottom: 1px solid rgba(0,0,0,0.1); flex-shrink: 0;
                height: 60px; box-sizing: border-box;
            }
            /* Hide the drag handle div explicitly */
            .svr-overlay-header > div:first-child { display: none !important; }
            
            .svr-overlay-title { padding: 0; margin: 0; color: #333 !important; font-size: 1.3rem; flex-grow: 1; text-align: left; }
            .svr-overlay-close { 
                width: 32px; height: 32px; background: rgba(0,0,0,0.1); 
                border-radius: 50%; display: flex; align-items: center; 
                justify-content: center; cursor: pointer; color: #333; 
                transition: background 0.2s; flex-shrink: 0;
            }
            .svr-overlay-close:hover { background: rgba(0,0,0,0.2); }

            /* Sticky categorie-headers voor een betere UX */
            .filter-section-card { overflow: visible !important; }
            .filter-section-header { 
                position: sticky !important; 
                top: calc(var(--filters-height, 0px) - 15px) !important; 
                z-index: 10 !important; 
                box-shadow: 0 2px 5px rgba(0,0,0,0.1);
            }

            /* Content scrollable maken zonder header te pushen */
            #svr-filter-overlay-content, #svr-favorites-overlay-content {
                flex: 1 1 auto;
                overflow-y: auto !important;
                background-color: #f8f8f8;
            }
            .svr-overlay-footer {
                flex-shrink: 0;
                background-color: #f0f0f0;
            }

            /* Specific styles for active filter bar within injected CSS */
            .filters-nav-container {
                width: calc(100% - 24px); /* Account for svr-header's 12px horizontal padding on each side */
                margin: 0 auto; /* Center it */
                /* height and other properties remain from general styles */
            }

            .active-filters-bar {
                justify-content: flex-end;
                /* padding-right handled by local_style.css for desktop alignment */
                padding-left: 40px; /* Space for arrow */
            }

            /* Spacing between chips */
            .active-filters-bar .active-filter-chip {
                margin-right: 8px;
                margin-left: 0;
            }

            /* No specific positioning for arrows here, general styles apply */
        }
    `;
    const style = document.createElement('style'); style.appendChild(document.createTextNode(css)); document.head.appendChild(style);

    const backdrop = document.createElement('div'); backdrop.id = 'svr-filter-backdrop'; document.body.appendChild(backdrop);
    const overlay = document.createElement('div'); overlay.id = 'svr-filter-overlay';
    overlay.innerHTML = `
        <div class="svr-overlay-header" id="filter-drag-header">
            <div style="width: 100%; display: flex; justify-content: center; margin-bottom: 10px; pointer-events: none;"><div style="width: 40px; height: 5px; background: #BBB; border-radius: 3px;"></div></div>
            <h3 class="svr-overlay-title">Filters</h3>
            <div class="svr-overlay-close" onclick="window.closeFilterOverlay()"><i class="fas fa-times"></i></div>
        </div>
        <div id="svr-filter-overlay-content">
            <div id="active-filters-holder"><div id="active-tags-container"></div></div>
            <div id="filter-loading" style="text-align:center; padding: 40px;"><i class="fas fa-spinner fa-spin fa-2x" style="color:#008AD3"></i><p>Filters ophalen...</p></div>
            <div id="filter-container"></div>
        </div>
        <div class="svr-overlay-footer">
            <button id="svr-filter-reset-btn" class="svr-footer-btn">Wis filters</button>
            <button id="svr-filter-apply-btn" class="svr-footer-btn">Toepassen</button>
        </div>
    `;
    document.body.appendChild(overlay);

    const content = overlay.querySelector('#filter-container');
    const loading = overlay.querySelector('#filter-loading');

    // Generic Swipe-to-Close Logic - shared backdrop ONLY for filter (favorites now floating, no backdrop on mobile)
    // Floating sheets (mobile-detail-sheet, mobile-favorites-sheet) do NOT use backdrop.
    function isAnyOverlayOpen() {
        var fEl = document.getElementById('svr-filter-overlay');
        var fvEl = document.getElementById('svr-favorites-overlay');
        if (fEl && fEl.classList.contains('open')) return true;
        // On mobile favorites uses float: old overlay not considered open for backdrop
        if (!isDesktopView()) {
            if (window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen && window.mobileFavoritesFloat.isOpen()) return false;
        }
        if (fvEl && fvEl.classList.contains('open')) return true;
        return false;
    }
    function hideSharedBackdropNow() {
        var bd = document.getElementById('svr-filter-backdrop');
        if (!bd) return;
        try { bd.classList.remove('open'); } catch(e){}
        bd.style.display = 'none';
        bd.style.opacity = '';
        bd.style.transform = '';
        bd.style.pointerEvents = 'none';
        setTimeout(function(){ try{ bd.style.pointerEvents=''; }catch(e){} }, 400);
    }
    function syncSharedBackdrop() {
        var bd = document.getElementById('svr-filter-backdrop');
        if (!bd) return;
        if (!isAnyOverlayOpen()) {
            hideSharedBackdropNow();
        } else {
            bd.style.display = 'block';
            // Force reflow then add open for fade-in
            try{ void bd.offsetWidth; }catch(e){}
            bd.classList.add('open');
        }
    }
    window.syncSharedBackdrop = syncSharedBackdrop;
    window.hideSharedBackdropNow = hideSharedBackdropNow;
    window.isAnyOverlayOpen = isAnyOverlayOpen;

    window.enableSwipeToClose = function(element, closeCallback, dragHandleSelector) {
        let startY = 0;
        let currentY = 0;
        let isDragging = false;
        const dragHandle = element.querySelector(dragHandleSelector || '.svr-overlay-header, .detail-header');
        if (!dragHandle) return;
        if (dragHandle._swipeBoundEl === element) return; // already bound to this element
        dragHandle._swipeBoundEl = element;

        dragHandle.addEventListener('touchstart', (e) => {
            if (!e.touches || e.touches.length !== 1) return;
            startY = e.touches[0].clientY;
            currentY = startY;
            isDragging = true;
            element.style.transition = 'none';
        }, {passive: true});

        dragHandle.addEventListener('touchmove', (e) => {
            if (!isDragging) return;
            if (!e.touches || e.touches.length !== 1) return;
            currentY = e.touches[0].clientY;
            const deltaY = currentY - startY;
            if (deltaY > 0) {
                if (e.cancelable) e.preventDefault();
                element.style.transform = 'translateY('+deltaY+'px)';
            }
        }, {passive: false});

        dragHandle.addEventListener('touchend', (e) => {
            if (!isDragging) return;
            isDragging = false;
            const deltaY = currentY - startY;
            const threshold = 80;
            if (deltaY > threshold) {
                // HARD HIDE immediately - do not wait for history/popstate
                try {
                    element.style.transition = 'transform 0.32s cubic-bezier(0.25, 0.1, 0.25, 1)';
                    element.style.transform = 'translateY(100%)';
                } catch(err){}
                // Remove open synchronously and hide backdrop now
                setTimeout(function(){
                    try { element.classList.remove('open'); } catch(err){}
                    try { element.style.transition = ''; element.style.transform = ''; } catch(err){}
                    // Kill shared backdrop immediately
                    try {
                        var bd = document.getElementById('svr-filter-backdrop');
                        if (bd) {
                            bd.classList.remove('open');
                            bd.style.display = 'none';
                            bd.style.opacity = '';
                            bd.style.transform = '';
                        }
                    } catch(err){}
                    if (window.syncSharedBackdrop) { try{ window.syncSharedBackdrop(); }catch(e){} }
                    try { if (typeof closeCallback === 'function') closeCallback(); } catch(err){}
                }, 40);
            } else {
                element.style.transition = 'transform 0.28s cubic-bezier(0.32,0.72,0,1)';
                element.style.transform = 'translateY(0)';
                setTimeout(function(){ try{ element.style.transition=''; element.style.transform=''; }catch(e){} }, 320);
            }
            startY = 0;
            currentY = 0;
        });
    };

window.hideFilterOverlay = function() {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'svr-nav', panel: 'filter', open: false }, '*');
    }
    var isDesktop = isDesktopView();
    // Mobile floating sheet path – backdrop-less
    if(!isDesktop || (window.isLandscapeFloat && window.isLandscapeFloat())){
        try{ if(window.mobileFilterFloat) window.mobileFilterFloat.hideImmediate(); }catch(e){}
        try{ var old=document.getElementById('svr-filter-overlay'); if(old){ old.classList.remove('open'); old.style.transform=''; old.style.transition=''; } }catch(e){}
        try{ var bd=document.getElementById('svr-filter-backdrop'); if(bd){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } }catch(e){}
        if (window.syncSharedBackdrop) window.syncSharedBackdrop();
        return;
    }
    var filterEl = document.getElementById('svr-filter-overlay');
    var backdrop = document.getElementById('svr-filter-backdrop');
    if (!filterEl) { if (backdrop){ backdrop.classList.remove('open'); backdrop.style.display='none'; } if (window.syncSharedBackdrop) window.syncSharedBackdrop(); return; }
    try { filterEl.style.transition = ''; filterEl.style.transform = ''; } catch(e){}
    filterEl.classList.remove('open');
    closeRightPanel();
    filterEl.style.display = 'none';
    var favOpen = false;
    try { var fvX=document.getElementById('svr-favorites-overlay'); favOpen = fvX && fvX.classList.contains('open'); } catch(e){}
    if (!favOpen && backdrop) {
        backdrop.classList.remove('open');
        backdrop.style.display = 'none';
        backdrop.style.opacity='';
        backdrop.style.transform='';
    }
    if (window.syncSharedBackdrop) window.syncSharedBackdrop();
};

    window.closeFilterOverlay = function() {
        const isDesktop = isDesktopView();
        if(!isDesktop || (window.isLandscapeFloat && window.isLandscapeFloat())){
            // Mobile floating sheet: close animates, then history.back
            try{ if(window.mobileFilterFloat && window.mobileFilterFloat.isOpen && window.mobileFilterFloat.isOpen()){ window.mobileFilterFloat.close({silentHistory:false}); return; } }catch(e){}
            window.hideFilterOverlay();
            const st2 = history.state;
            if (st2 && st2.view === 'filters') { window._closingFilter=true; setTimeout(function(){window._closingFilter=false;},1200); history.back(); }
            return;
        }
        const st = history.state;
        const hasHistory = st && (st.view === 'filters' || st.view === 'favorites' || st.view === 'detail');
        window.hideFilterOverlay();
        window._closingFilter = true;
        setTimeout(function(){ window._closingFilter = false; }, 1200);
        if (hasHistory) { history.back(); }
    };
    backdrop.onclick = function(){
        var fv=document.getElementById('svr-favorites-overlay');
        var fl=document.getElementById('svr-filter-overlay');
        if(fl && fl.classList.contains('open')){ window.closeFilterOverlay(); return; }
        // Old favorites overlay (desktop + legacy mobile fallback)
        if(fv && fv.classList.contains('open')){ window.closeFavoritesOverlay(); return; }
        // New mobile floating sheets – backdrop should normally be hidden, but handle if tapped
        if(window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen && window.mobileFavoritesFloat.isOpen()){
            window.mobileFavoritesFloat.close({silentHistory:false}); return;
        }
        if(window.mobileDetailFloat && window.mobileDetailFloat.isOpen()){
            window.mobileDetailFloat.close({silentHistory:false}); return;
        }
        // Extra safety: ensure backdrop hidden on tap
        try {
            var bd2=document.getElementById('svr-filter-backdrop');
            if(bd2){ bd2.classList.remove('open'); bd2.style.display='none'; bd2.style.opacity=''; bd2.style.transform=''; }
        } catch(e){}
        if(window.syncSharedBackdrop) window.syncSharedBackdrop();
    };

    // Enable swipe for filter overlay
    window.enableSwipeToClose(overlay, window.closeFilterOverlay, '.svr-overlay-header');

    // --- FAVORIETEN OVERLAY (zelfde opbouw als de Filters-overlay) ---
    const favOverlay = document.createElement('div'); favOverlay.id = 'svr-favorites-overlay';
    favOverlay.innerHTML = `
        <div class="svr-overlay-header" id="favorites-drag-header">
            <div style="width: 40px; height: 5px; background: #BBB; border-radius: 3px;"></div>
            <h3 class="svr-overlay-title">Favorieten</h3>
            <div class="svr-overlay-close" onclick="window.closeFavoritesOverlay()"><i class="fas fa-times"></i></div>
        </div>
        <div id="svr-favorites-overlay-content">
            <div id="favorites-container"></div>
        </div>
        <div class="svr-overlay-footer">
            <button id="svr-favorites-reset-btn" class="svr-footer-btn" onclick="window.clearFavorites()">Wis favorieten</button>
        </div>
    `;
    document.body.appendChild(favOverlay);
    window.enableSwipeToClose(favOverlay, window.closeFavoritesOverlay, '.svr-overlay-header');

    // Kruisje in het zoekveld: alleen het zoekveld legen (en suggesties
    // verbergen), zodat de gebruiker direct een nieuwe plaatsnaam kan
    // invullen. Kaart, sheet, selectie en filters blijven ongemoeid.
    window.resetSearch = function() {
        window._searchIntent = null;
        $('#searchResetBtn').hide();
        $('#searchInput').val('');
        $('#suggestionsList').hide();
    };

// [SECTION: MOBILE_FILTER_FLOAT] mobile floating sheet reusing MOBILE_FLOAT_SHARED – restored after reset
(function(){
    if(window.SVR_FILTER_FLOAT_READY) return;
    window.SVR_FILTER_FLOAT_READY = true;
    function qs(id){return document.getElementById(id);}
    var floatEl=null, scrollEl=null, headerEl=null;
    var isOpen=false, activeAnim=null, animGen=0;
    var pointerId=null, startY=0, currentDY=0, dragFrame=0, velSamples=[], dragActive=false;

    function isDesktop(){ return typeof isDesktopView==='function'?isDesktopView():false; }
    function ensureEls(){
        floatEl=qs('mobile-filter-sheet');
        if(floatEl){
            scrollEl=qs('mobile-filter-scroll')||floatEl.querySelector('.mfs-scroll');
            headerEl=qs('mobile-filter-sheet-header')||floatEl.querySelector('.mfs-header');
            if(!scrollEl){ scrollEl=document.createElement('div'); scrollEl.id='mobile-filter-scroll'; scrollEl.className='mfs-scroll mobile-filter-scroll'; floatEl.appendChild(scrollEl); }
            if(!headerEl){ headerEl=document.createElement('div'); headerEl.id='mobile-filter-sheet-header'; headerEl.className='mfs-header'; floatEl.insertBefore(headerEl, floatEl.firstChild); }
            return true;
        }
        return false;
    }
    function cancelAnim(){ animGen++; if(activeAnim){try{activeAnim.cancel();}catch(e){} activeAnim=null;} }
    function clearFloatStyles(){ if(!floatEl) return; try{ floatEl.getAnimations&&floatEl.getAnimations().forEach(function(a){try{a.cancel();}catch(e){}});}catch(e){} floatEl.style.removeProperty('transform'); floatEl.style.removeProperty('opacity'); floatEl.style.removeProperty('will-change'); floatEl.classList.remove('is-dragging'); }
    function computeHeight(){ return window.SVR_FLOAT_SHARED ? window.SVR_FLOAT_SHARED.computeHeight() : 400; }
    function escDiv(s){ var d=document.createElement('div'); d.textContent=String(s||''); return d.innerHTML; }

    function renderHeader(){
        if(!headerEl) return;
        headerEl.innerHTML='<div class="mfs-drag-handle" aria-hidden="true"></div><div class="mfs-header-row"><h3 class="mfs-h-title">Filters</h3></div>';
    }
    function renderBody(){
        if(!scrollEl) return;
        // Try to clone existing filter-container from desktop overlay if built
        try{
            var src=document.getElementById('filter-container');
            if(src && src.children.length>0){
                // Deep clone section cards
                var containerId='mobile-filter-container';
                var target=scrollEl.querySelector('#'+containerId);
                if(!target){
                    scrollEl.innerHTML='<div id="'+containerId+'"></div><div id="mobile-active-filters-holder" style="display:none"><div id="mobile-active-tags-container"></div></div>';
                    target=scrollEl.querySelector('#'+containerId);
                }
                // Copy HTML but keep checkbox states synchronized
                target.innerHTML=src.innerHTML;
                // Wire up same onFilterChange and toggle logic in mobile clone
                try{
                    var allCb=target.querySelectorAll('input[type=\"checkbox\"]');
                    var origCb=src.querySelectorAll('input[type=\"checkbox\"]');
                    for(var i=0;i<allCb.length&&i<origCb.length;i++){
                        allCb[i].checked=origCb[i].checked;
                    }
                    allCb.forEach(function(cb){
                        cb.addEventListener('change', function(){
                            try{
                                var orig=document.querySelector('#filter-container input[value=\"'+cb.value+'\"]');
                                if(orig) orig.checked=cb.checked;
                                if(window.onFilterChange) window.onFilterChange();
                            }catch(e){}
                            // sync other way too
                            try{
                                var mobOther=scrollEl.querySelectorAll('input[value=\"'+cb.value+'\"]');
                                mobOther.forEach(function(o){ if(o!==cb) o.checked=cb.checked; });
                            }catch(e){}
                        });
                    });
                    // make headers toggleable
                    target.querySelectorAll('.filter-section-header').forEach(function(h){
                        h.addEventListener('click', function(){
                            var active=this.classList.contains('active');
                            this.classList.toggle('active');
                            var body=this.nextElementSibling;
                            if(body&&body.classList.contains('filter-section-body')){
                                body.classList.toggle('show');
                                if(!active){
                                    var card=this.closest('.filter-section-card');
                                    if(card) setTimeout(function(){ try{card.scrollIntoView({behavior:'smooth',block:'start'});}catch(e){} },50);
                                }
                            }
                        });
                    });
                    target.querySelectorAll('.filter-sub-toggle').forEach(function(tg){
                        tg.addEventListener('click', function(){
                            this.classList.toggle('active');
                            var sub=this.nextElementSibling;
                            if(sub&&sub.classList.contains('filter-sub-content')) sub.classList.toggle('show');
                        });
                    });
                }catch(e){}
                // copy active tags holder
                try{
                    var srcHolder=document.getElementById('active-filters-holder');
                    var srcTags=document.getElementById('active-tags-container');
                    var mobHolder=scrollEl.querySelector('#mobile-active-filters-holder');
                    var mobTags=scrollEl.querySelector('#mobile-active-tags-container');
                    if(srcTags&&mobTags){ mobTags.innerHTML=srcTags.innerHTML; mobHolder.style.display=srcHolder?srcHolder.style.display:'none'; mobHolder.style.cssText+= ';background:#f0f0f0;padding:4px 12px; border-radius:8px; margin:8px 12px;'; }
                }catch(e){}
                try{ scrollEl.scrollTop=0; }catch(e){}
                return;
            } else {
                // No src yet – show loading and trigger fetch
                if(!scrollEl.querySelector('#mobile-filter-container')){
                    scrollEl.innerHTML='<div id=\"mobile-filter-container\"><div style=\"text-align:center;padding:40px;\"><i class=\"fas fa-spinner fa-spin fa-2x\" style=\"color:#008AD3\"></i><p>Filters ophalen...</p></div></div>';
                }
            }
        }catch(e){
            scrollEl.innerHTML='<div style=\"padding:20px;text-align:center;\">Fout bij laden filters</div>';
        }
    }

    function inLandscapeFloat(){ return !!(window.isLandscapeFloat && window.isLandscapeFloat()); }
    function openFloating(){
        if(isDesktop() && !inLandscapeFloat()) return false;
        if(!ensureEls()) return false;
        if(isOpen){ renderBody(); return true; }
        cancelAnim(); clearFloatStyles();
        try{ computeHeight(); }catch(e){}
        renderHeader(); renderBody();
        try{ floatEl.classList.add('is-open'); floatEl.style.visibility='visible'; floatEl.setAttribute('aria-hidden','false'); isOpen=true; document.body.classList.add('detail-sheet-open'); }catch(e){ isOpen=true; }
        try{
            var old=document.getElementById('svr-filter-overlay'); if(old){ old.classList.remove('open'); old.style.transform=''; old.style.transition=''; }
            var bd=document.getElementById('svr-filter-backdrop'); if(bd){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; }
            if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
        }catch(e){}
        try{
            var anim=floatEl.animate([{transform:'translateY(20px)', opacity:0},{transform:'translateY(0px)', opacity:1}],{duration:320,easing:'cubic-bezier(0.32,0.72,0,1)',fill:'both'});
            activeAnim=anim;
            var gen=animGen;
            anim.finished.then(function(){ if(gen!==animGen) return; activeAnim=null; try{floatEl.style.transform=''; floatEl.style.opacity='';}catch(e){} }).catch(function(){});
        }catch(e){}
        return true;
    }

    function closeFloating(opts){
        opts=opts||{}; if(!ensureEls()) return; if(!isOpen){ return; }
        cancelAnim(); dragActive=false; pointerId=null;
        var gen=animGen; var anim=null;
        try{ anim=floatEl.animate([{transform:'translateY(0px)', opacity:1},{transform:'translateY(32px)', opacity:0}],{duration:280,easing:'cubic-bezier(0.32,0.72,0,1)',fill:'forwards'}); }catch(e){ anim=null; }
        activeAnim=anim;
        var finish=function(){
            if(gen!==animGen) return; activeAnim=null;
            try{ if(anim) anim.cancel(); }catch(e){}
            clearFloatStyles();
            floatEl.classList.remove('is-open'); floatEl.style.visibility='hidden'; floatEl.setAttribute('aria-hidden','true');
            if(scrollEl){ try{scrollEl.scrollTop=0;}catch(e){} }
            if(headerEl) headerEl.innerHTML='';
            document.body.classList.remove('detail-sheet-open');
            isOpen=false;
            try{ var bd=document.getElementById('svr-filter-backdrop'); if(bd){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } }catch(e){}
            if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
            if(!opts.silentHistory && history.state && history.state.view==='filters'){ history.back(); }
        };
        if(anim && anim.finished) anim.finished.then(finish).catch(finish); else setTimeout(finish,30);
    }

    function hideImmediate(){
        if(!ensureEls()) return; cancelAnim(); clearFloatStyles();
        floatEl.classList.remove('is-open'); floatEl.style.visibility='hidden'; floatEl.setAttribute('aria-hidden','true');
        if(scrollEl){ try{scrollEl.scrollTop=0;}catch(e){} }
        if(headerEl) headerEl.innerHTML='';
        document.body.classList.remove('detail-sheet-open'); isOpen=false;
        try{ var bd=document.getElementById('svr-filter-backdrop'); if(bd){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } }catch(e){}
        if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
    }

    function applyAndClose(){
        try{
            // Sync mobile checkboxes back to main overlay before applying
            var src=document.getElementById('filter-container');
            var mob=scrollEl?scrollEl.querySelector('#mobile-filter-container'):null;
            if(src&&mob){
                var mobCbs=mob.querySelectorAll('input[type=\"checkbox\"]');
                mobCbs.forEach(function(mcb){
                    try{ var orig=src.querySelector('input[value=\"'+mcb.value+'\"]'); if(orig) orig.checked=mcb.checked; }catch(e){}
                });
            }
        }catch(e){}
        // Now call the real apply handler (which reads from main overlay)
        try{ var applyBtn=document.getElementById('svr-filter-apply-btn'); if(applyBtn&&applyBtn.onclick) applyBtn.onclick(); }catch(e){ try{ window.closeFilterOverlay(); }catch(_){} }
        // closeFloating will be triggered via hideFilterOverlay+history but ensure mobile closed
        closeFloating({silentHistory:false});
    }

    function startDrag(e){ startY=e.clientY; currentDY=0; pointerId=e.pointerId; velSamples=[]; dragActive=false; window.addEventListener('pointermove', onPointerMove, {passive:false}); window.addEventListener('pointerup', onPointerUp); window.addEventListener('pointercancel', onPointerUp); }
    function onPointerMove(e){
        if(pointerId!==null&&e.pointerId!==pointerId) return;
        var now=performance.now(); velSamples.push([now, e.clientY]); while(velSamples.length&&now-velSamples[0][0]>300) velSamples.shift();
        var dy=e.clientY-startY;
        if(!dragActive){ if(Math.abs(dy)<6) return; if(dy<0) return; }
        if(!dragActive){ dragActive=true; floatEl.classList.add('is-dragging'); try{ floatEl.setPointerCapture(pointerId);}catch(_){} }
        if(e.cancelable) e.preventDefault();
        currentDY=Math.max(0, dy);
        if(!dragFrame){ dragFrame=requestAnimationFrame(function(){ dragFrame=0; floatEl.style.transform='translateY('+currentDY+'px)'; }); }
    }
    function onPointerUp(){
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        var wasDragging=dragActive; dragActive=false; if(dragFrame){ cancelAnimationFrame(dragFrame); dragFrame=0; }
        try{ if(pointerId!==null) floatEl.releasePointerCapture(pointerId);}catch(_){} pointerId=null;
        if(floatEl) floatEl.classList.remove('is-dragging');
        if(!wasDragging) return;
        var threshold=90; var vel=0; if(velSamples.length>=2){ var last=velSamples[velSamples.length-1]; var first=velSamples[0]; var dt=last[0]-first[0]; if(dt>20) vel=(last[1]-first[1])/dt; }
        var shouldClose=currentDY>threshold||(vel>0.6&&currentDY>30);
        if(shouldClose){ closeFloating({silentHistory:false}); }
        else { floatEl.style.transition='transform 260ms cubic-bezier(0.32,0.72,0,1)'; floatEl.style.transform='translateY(0px)'; setTimeout(function(){ if(floatEl){ floatEl.style.transition=''; floatEl.style.transform=''; } },280); }
    }
    function initEvents(){
        if(!ensureEls()) return;
        headerEl.addEventListener('pointerdown', function(ev){
            if(!isOpen) return; if(ev.pointerType==='mouse'&&ev.button!==0) return;
            startDrag(ev);
        }, {passive:false});
        document.addEventListener('keydown', function(ev){ if(ev.key==='Escape'&&isOpen) closeFloating({silentHistory:false}); });
        window.addEventListener('resize', function(){ if(isOpen) computeHeight(); });
    }

    window.mobileFilterFloat={open:openFloating, close:closeFloating, hideImmediate:hideImmediate, applyAndClose:applyAndClose, isOpen:function(){return isOpen;}};
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', initEvents); else initEvents();
})();

    window.toggle_filters = async function() {
        const isDesktop = isDesktopView();

        if (window.parent !== window) {
            window.parent.postMessage({ type: 'svr-nav', panel: 'filter', open: true }, '*');
        }

        if (isDesktop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
            const filterEl = document.getElementById('svr-filter-overlay');
            
            // Toggle: als filter al open is, sluit het
            if (document.body.classList.contains('panel-open') && filterEl.style.display === 'block') {
                if (window.parent !== window) {
                    window.parent.postMessage({ type: 'svr-nav', panel: 'filter', open: false }, '*');
                }
                closeRightPanel();
                return;
            }

            // Open filter rechts
            openRightPanel('filter');
            filterEl.classList.add('open');

            // Push state voor backknop
            history.pushState({ view: 'filters' }, "");

            if (content.children.length === 0 && !window.isFetchingFilters) await fetchFilterData();
        } else {
            // Mobile: floating sheet pattern (same as favorites/detail), NO backdrop
            // If favorites float open, close it visually and replace history entry so back goes to map, not favorites
            var wasFavFloatOpen = false;
            try { wasFavFloatOpen = (window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen && window.mobileFavoritesFloat.isOpen()); } catch(e){}
            if(wasFavFloatOpen){ try{ window.mobileFavoritesFloat.hideImmediate(); }catch(e){} }
            // also clear legacy overlay fallback
            try{ var favOv=document.getElementById('svr-favorites-overlay'); if(favOv&&favOv.classList.contains('open')){ favOv.classList.remove('open'); favOv.style.transform=''; favOv.style.transition=''; } }catch(e){}
            // Ensure filter data loaded, then open floating sheet
            if (content.children.length === 0 && !window.isFetchingFilters) {
                await fetchFilterData();
            }
            // Close old overlay path, open new float
            try{ var fl=document.getElementById('svr-filter-overlay'); if(fl){ fl.classList.remove('open'); fl.style.transform=''; fl.style.transition=''; } }catch(e){}
            try{ var bd=document.getElementById('svr-filter-backdrop'); if(bd){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } }catch(e){}
            // close detail float if open (filter over detail) – silentHistory voorkomt history.back() in finishClose die de Filter-entry zou poppen
            try { if(window.mobileDetailFloat && window.mobileDetailFloat.isOpen()) window.mobileDetailFloat.close({silentHistory:true}); } catch(e){}
            var st2 = history.state;
            if (wasFavFloatOpen || (st2 && (st2.view === 'favorites' || st2.view === 'filters'))) {
                history.replaceState({ view: 'filters' }, "");
            } else {
                history.pushState({ view: 'filters' }, "");
            }
            if(window.mobileFilterFloat && window.mobileFilterFloat.open){
                window.mobileFilterFloat.open();
            } else {
                // fallback to legacy overlay if float not ready
                backdrop.style.display = 'block';
                overlay.style.transform = '';
                overlay.classList.add('open');
                backdrop.classList.add('open');
            }
        }
    };

    window.isFetchingFilters = false;
// Filterlay-out exact volgens de originele PWA: 2 secties
    // ('Zoek op land' en 'Populaire faciliteiten'), met de overige
    // categorieën als inklapbare sub-dropdowns (.filter-sub-toggle).
    // Opties worden gevuld uit de daadwerkelijke data (via /api/filter-data),
    // zodat elke optie in de API ook echt matcht en er niets ontbreekt.
    const PRIMARY_COUNTRIES = ['Nederland', 'Frankrijk', 'Duitsland', 'Portugal', 'Tsjechië'];

    const POPULAR_FACILITIES = ['Kindercamping', 'Prive sanitair', 'Viswater op de camping', 'WiFi', 'Camping hele jaar geopend', 'Zwemwater in omgeving'];

    const FACILITY_GROUPS = [
        { title: 'Kampeerplaatsen', items: ['6 Ampère', '10 Ampère', '16 Ampère', 'Alleen tent kamperen', 'Tot 20 kampeerplaatsen', '> 20 kampeerplaatsen', '> 40 kampeerplaatsen', 'Seizoensplaatsen', 'Verharde kampeerplaatsen', 'Wateraansluiting op kampeerplts.', 'Waterafvoer op kampeerplts.', 'Trekkersveld tent aanw.'] },
        { title: 'Verhuur(accommodaties)', items: ['Huren hele jaar mogelijk', 'Verhuur met eigen sanitair', 'Alleen iets te huur', 'Appartement', 'Bed & Breakfast', 'Groepsruimte meer dan 20 personen', 'Groepsruimte tot 20 personen', 'Huren tot 2 personen', 'Huren tot 4 personen', 'Huren meer dan 4 personen', 'Kamer', '(Sta) Caravan', '(Safari)Tent', 'Trekkershut/ Chalet', 'Vakantiehuis(je)'] },
        { title: 'Campers', items: ['Alleen camperplaatsen', 'Campers welkom > 7.50m', 'Campers welkom < 7.50m', 'Loosplaats camper', 'Verharde camperplaatsen'] },
        { title: 'Soort camping', items: ['Adults only', 'Autovrije camping', 'Bio / Ecologisch', 'Boerderij', 'Fien en Teun camping', 'Geen boerderij', 'Naturistencamping'] },
        { title: 'Natuur/ Ligging', items: ['Bergen in omgeving', 'Bos in omgeving', 'Vaarwater op de camping', 'Viswater in omgeving', 'Zee in de omgeving', 'Zwemwater op camping'] },
        { title: 'Faciliteiten', items: ['Broodjesservice', 'Sauna', 'Speelgelegenheid', 'Wasfaciliteiten'] },
        { title: 'Huisdieren', items: ['Huisdieren niet toegestaan', 'Huisdier welkom', 'Huisdieren toegestaan in verhuuracc.', 'Hondenfaciliteiten op camping'] },
        { title: 'Voorzieningen', items: ['Dagelijkse voorzieningen in omg.', 'Eetgelegenheid', 'Laadpaal elektr. auto', 'Manege in omgeving', 'Openbaar vervoer', 'Paarden welkom', "Paardenpony's aanwezig", 'Pinnen mogelijk', 'Recreatieruimte', 'Rolstoeltoegankelijk sanitair', 'Terras', 'Voorzieningen mindervaliden', 'Winkeltje/verkoop (eigen) producten', 'Winterstalling'] },
        { title: 'Tarieven', items: [] }
    ];

    // Tarieven-filters exact zoals op svr.nl. De eerste drie horen bij het
    // laagseizoen (tar_cat_laag), de laatste drie bij het hoogseizoen
    // (tar_cat_hoog): 1 munt = lager, 2 munten = gelijk, 3 munten = hoger
    // dan het SVR-richttarief.
    const TARIEVEN_OPTIONS = [
        { name: '€  -  lager dan het SVR-richttarief', tarcat: 'laag', value: 1 },
        { name: '€€ - gelijk aan het SVR-richttarief', tarcat: 'laag', value: 2 },
        { name: '€€€ - hoger dan het SVR-richttarief', tarcat: 'laag', value: 3 },
        { name: '€ - lager dan het SVR-richttarief', tarcat: 'hoog', value: 1 },
        { name: '€€ - gelijk aan het SVR-richttarief', tarcat: 'hoog', value: 2 },
        { name: '€€€ - hoger dan het SVR-richttarief', tarcat: 'hoog', value: 3 }
    ];

    // Dynamische guid -> API param lookup, gevuld zodra de filterdata geladen is
    window._filterLookup = null;

    // Vertaal geselecteerde guids naar API params (country + facilities + tariefcategorie)
    window.filterParamsFromGuids = function(guids) {
        const result = { country: null, countries: [], facilities: [], tarcatLaag: [], tarcatHoog: [] };
        const lookup = window._filterLookup || {};
        (guids || []).forEach(guid => {
            const api = lookup[guid];
            if (!api) return;
            if (api.country && !result.countries.includes(api.country)) result.countries.push(api.country);
            if (api.facility && !result.facilities.includes(api.facility)) result.facilities.push(api.facility);
            if (api.tarcat === 'laag' && !result.tarcatLaag.includes(api.value)) result.tarcatLaag.push(api.value);
            if (api.tarcat === 'hoog' && !result.tarcatHoog.includes(api.value)) result.tarcatHoog.push(api.value);
        });
        // De API neemt comma-gescheiden landen (unie van de resultaten);
        // `country` blijft als eerste land bestaan voor bestaande checks.
        result.country = result.countries.length ? result.countries.join(',') : null;
        return result;
    };

    // Filterdata (landen + faciliteiten met aantallen) verandert alleen bij een
    // backend-sync. Cache de respons in localStorage met de app-versie en een
    // TTL van 24 uur, zodat het openen van het filterpaneel de D1-database
    // vrijwel nooit hoeft te raken.
    const FILTER_DATA_CACHE_KEY = 'svrc_filter_data_cache';
    const FILTER_DATA_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

    function readFilterDataCache() {
        try {
            const raw = localStorage.getItem(FILTER_DATA_CACHE_KEY);
            if (!raw) return null;
            const entry = JSON.parse(raw);
            return (entry && entry.data) ? entry : null;
        } catch (e) {
            return null;
        }
    }

    async function loadFilterData() {
        const cached = readFilterDataCache();
        const now = Date.now();
        if (cached && cached.version === window.SVR_PWA_VERSION && (now - cached.fetchedAt) < FILTER_DATA_CACHE_TTL_MS) {
            logDebug("Filterdata uit cache (localStorage) geladen.");
            return cached.data;
        }
        try {
            const apiBase = window.API_BASE || 'https://svr-backend.e60-manuels.workers.dev';
            const res = await fetch(apiBase + '/api/filter-data');
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            try {
                localStorage.setItem(FILTER_DATA_CACHE_KEY, JSON.stringify({ version: window.SVR_PWA_VERSION, fetchedAt: now, data: data }));
            } catch (e) { /* localStorage vol/niet beschikbaar: gewoon zonder cache verder */ }
            return data;
        } catch (e) {
            // Netwerkfout (of geen internet): serveer liever verouderde data uit
            // de cache dan helemaal geen filterpaneel.
            if (cached && cached.data) {
                logDebug("Filterdata ophalen mislukt, verouderde cache gebruikt.");
                return cached.data;
            }
            throw e;
        }
    }

    async function fetchFilterData() {
        if (window.isFetchingFilters) return;
        window.isFetchingFilters = true;
        try {
            logDebug("Filterdata ophalen via API...");
            const filterData = await loadFilterData();

            const countries = (filterData.countries || []).filter(c => c && c.name);
            const facilities = (filterData.facilities || []).filter(f => f && f.name);
            const facByName = {};
            facilities.forEach(f => { facByName[f.name] = f; });
            const countryByName = {};
            countries.forEach(c => { countryByName[c.name] = c; });

            loading.style.display = 'none';
            content.innerHTML = '';

            // Bouw exact 2 secties zoals in de originele PWA:
            // 1) 'Zoek op land' (primair + 'Overige landen'-subdropdown)
            // 2) 'Populaire faciliteiten' (populaire items + faciliteitgroepen als subdropdowns)
            const lookup = {};
            let guidCounter = 1;

            const makeItem = (name, api) => {
                const guid = 'g' + (guidCounter++);
                lookup[guid] = api;
                return { name, guid };
            };
            const countryItem = (name) => makeItem(name, { country: name });
            const facItem = (f) => makeItem(f.name, { facility: f.raw || f.name });
            const tarcatItem = (o) => makeItem(o.name, { tarcat: o.tarcat, value: o.value });

            const facilityGroups = FACILITY_GROUPS.map(g => ({
                title: g.title,
                items: g.title === 'Tarieven'
                    ? TARIEVEN_OPTIONS.map(tarcatItem)
                    : g.items.filter(n => facByName[n]).map(n => facItem(facByName[n]))
            })).filter(g => g.items.length > 0);
            const listedFacilityNames = new Set(POPULAR_FACILITIES);
            FACILITY_GROUPS.forEach(g => g.items.forEach(n => listedFacilityNames.add(n)));
            const unlistedFacilities = facilities.filter(f => !listedFacilityNames.has(f.name));
            if (unlistedFacilities.length > 0) {
                facilityGroups.push({
                    title: 'Overige faciliteiten',
                    items: unlistedFacilities.map(facItem)
                });
            }

            const SECTIONS = [
                {
                    title: 'Zoek op land',
                    open: false,
                    items: PRIMARY_COUNTRIES.filter(n => countryByName[n]).map(countryItem),
                    subGroups: [
                        { title: 'Overige landen', items: countries.filter(c => PRIMARY_COUNTRIES.indexOf(c.name) === -1).map(c => countryItem(c.name)) }
                    ]
                },
                {
                    title: 'Populaire faciliteiten',
                    open: true,
                    items: POPULAR_FACILITIES.filter(n => facByName[n]).map(n => facItem(facByName[n])),
                    subGroups: facilityGroups
                }
            ].filter(s => s.items.length > 0 || s.subGroups.length > 0);

            window._filterLookup = lookup;

            const escapeHtml = (s) => String(s)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');

            const addItem = (body, item) => {
                const checked = (window.currentFilters || []).includes(item.guid) ? 'checked' : '';
                const div = document.createElement('div');
                div.className = 'filter-item';
                div.innerHTML = `<input type="checkbox" value="${item.guid}" ${checked} onchange="window.onFilterChange()"><label style="flex-grow: 1; cursor: pointer;" onclick="this.previousElementSibling.click()">${escapeHtml(item.name)}</label>`;
                body.appendChild(div);
            };

            const addSubGroup = (body, group) => {
                const toggle = document.createElement('div');
                toggle.className = 'filter-sub-toggle';
                toggle.innerHTML = `<span>${escapeHtml(group.title)}</span><i class="fas fa-caret-right"></i>`;
                const subContent = document.createElement('div');
                subContent.className = 'filter-sub-content';
                group.items.forEach(item => addItem(subContent, item));
                toggle.onclick = () => {
                    toggle.classList.toggle('active');
                    subContent.classList.toggle('show');
                };
                body.appendChild(toggle);
                body.appendChild(subContent);
            };

            SECTIONS.forEach(section => {
                const sectionCard = document.createElement('div');
                sectionCard.className = 'filter-section-card';

                const header = document.createElement('div');
                header.className = 'filter-section-header';
                header.innerHTML = `<h4>${escapeHtml(section.title)}</h4><i class="fas fa-chevron-down"></i>`;

                const body = document.createElement('div');
                body.className = 'filter-section-body';

                header.onclick = () => {
                    const isOpening = !header.classList.contains('active');
                    header.classList.toggle('active');
                    body.classList.toggle('show');
                    if (isOpening) {
                        setTimeout(() => sectionCard.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
                    }
                };

                if (section.open) {
                    header.classList.add('active');
                    body.classList.add('show');
                }

                section.items.forEach(item => addItem(body, item));
                section.subGroups.forEach(group => addSubGroup(body, group));

                sectionCard.appendChild(header);
                sectionCard.appendChild(body);
                content.appendChild(sectionCard);
            });

            logDebug("Filters succesvol opgebouwd: " + SECTIONS.length + " secties");
        } catch (e) {
            logDebug("Filter Fout: " + e.message);
            loading.style.display = 'none';
            content.innerHTML = '<div style="padding:20px;text-align:center;">Fout bij ophalen filters</div>';
        } finally {
            window.isFetchingFilters = false;
        }
    }
    // Functie om de navigatiepijltjes van de filterbalk bij te werken
    function updateFilterArrows() {
        const bar = document.getElementById('active-filters-bar');
        const leftArrow = document.getElementById('filter-arrow-left');
        const rightArrow = document.getElementById('filter-arrow-right');
        
        if (!bar || !leftArrow || !rightArrow) return;

        // Check if there is overflow
        const hasOverflow = bar.scrollWidth > bar.clientWidth;
        
        if (!hasOverflow) {
            leftArrow.classList.remove('visible');
            rightArrow.classList.remove('visible');
            return;
        }

        // Show/hide left arrow
        if (bar.scrollLeft > 5) {
            leftArrow.classList.add('visible');
        } else {
            leftArrow.classList.remove('visible');
        }

        // Show/hide right arrow
        // Gebruik een marge van 5px voor afrondingsverschillen
        if (bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 5) {
            rightArrow.classList.add('visible');
        } else {
            rightArrow.classList.remove('visible');
        }
    }

    // Initialiseer de navigatiepijltjes
    function initFilterNav() {
        const bar = document.getElementById('active-filters-bar');
        const leftArrow = document.getElementById('filter-arrow-left');
        const rightArrow = document.getElementById('filter-arrow-right');

        if (bar) {
            bar.addEventListener('scroll', updateFilterArrows);
            // Ook checken bij resize van het venster
            window.addEventListener('resize', updateFilterArrows);
        }

        if (leftArrow) {
            leftArrow.onclick = () => {
                if (bar) bar.scrollBy({ left: -150, behavior: 'smooth' });
            };
        }

        if (rightArrow) {
            rightArrow.onclick = () => {
                if (bar) bar.scrollBy({ left: 150, behavior: 'smooth' });
            };
        }
    }

    // Functie om de actieve filters UI bij te werken
    // target: 'overlay' (menu tags), 'header' (top chips), or 'both'
    // De hoogte van de header wordt door CSS bepaald: 60px, of 96px met
    // chipsbalk, plus de statusbalk. Die staat in --header-height en daar
    // leiden kaart, lijst en bottom sheet hun positie van af.
    // Deze functie hertekent de kaart zodra die hoogte verandert; hij zet
    // de variabele niet, want dat zou de header in een lus brengen.
    window.syncHeaderHeight = function () {
        if (map && !isDesktopView()) {
            try { map.invalidateSize({ pan: false }); } catch (err) { /* noop */ }
        }
        // Bij een gewijzigde headerhoogte moet het openstaande sheet zich
        // opnieuw meten, anders blijft hij op de oude hoogte staan.
        if (window.mobileSheet && typeof window.mobileSheet.applySnap === 'function') {
            const state = window.mobileSheet.getState();
            if (state && !isDesktopView()) {
                window.mobileSheet.applySnap(state, { silent: true });
            }
        }
    };
    window.addEventListener('resize', window.syncHeaderHeight);
    window.addEventListener('orientationchange', function () {
        setTimeout(window.syncHeaderHeight, 250);
    });

    function updateActiveFiltersUI(selectedItems, target = 'both') {
        // --- 1. Overlay Tags (Inside the filter menu) ---
        if (target === 'overlay' || target === 'both') {
            const tagsContainer = overlay.querySelector('#active-tags-container');
            const activeHolder = overlay.querySelector('#active-filters-holder');
            const overlayContent = overlay.querySelector('#svr-filter-overlay-content');

            tagsContainer.innerHTML = '';
            const oldHeight = activeHolder.style.display !== 'none' ? activeHolder.offsetHeight : 0;

            if (selectedItems.length > 0) {
                activeHolder.style.display = 'block';
                selectedItems.forEach(item => {
                    const tag = document.createElement('span');
                    tag.className = 'active-filter-tag';
                    tag.innerText = item.name;
                    tagsContainer.appendChild(tag);
                });
            } else {
                activeHolder.style.display = 'none';
            }

            setTimeout(() => {
                const newHeight = activeHolder.style.display !== 'none' ? activeHolder.offsetHeight : 0;
                const diff = newHeight - oldHeight;
                
                // Update dynamic CSS variable for sticky headers
                overlayContent.style.setProperty('--filters-height', newHeight + 'px');

                if (newHeight > 0) {
                    overlayContent.style.scrollPaddingTop = (newHeight + 15) + 'px';
                } else {
                    overlayContent.style.scrollPaddingTop = '15px';
                }
                if (diff !== 0 && overlayContent.scrollTop > 0) {
                    overlayContent.scrollBy({ top: -diff, behavior: 'instant' });
                }
            }, 1);
        }

        // --- 2. Header Chips (Top search bar) ---
        if (target === 'header' || target === 'both') {
            const headerBar = document.getElementById('active-filters-bar');
            const svrHeader = document.querySelector('.svr-header');
            
            if (headerBar) {
                headerBar.innerHTML = '';
                if (selectedItems.length > 0) {
                    document.body.classList.add('has-filters');
                    svrHeader.classList.add('has-filters');
                    selectedItems.forEach(item => {
                        const chip = document.createElement('div');
                        chip.className = 'active-filter-chip';
                        chip.innerHTML = `${item.name}<i class="fas fa-times-circle" data-guid="${item.guid}"></i>`;
                        headerBar.appendChild(chip);

                        chip.querySelector('i').onclick = (e) => {
                            e.stopPropagation();
                            const guid = e.target.getAttribute('data-guid');
                            window.removeFilterByGuid(guid);
                        };
                    });
                    
                    // Check pijltjes na het vullen van de chips
                    setTimeout(updateFilterArrows, 100);
                } else {
                    document.body.classList.remove('has-filters');
                    svrHeader.classList.remove('has-filters');
                }

                // De header groeit of krimpt met de chips; de CSS-variabele
                // --header-height bepaalt waar de kaart en het bottom sheet
                // beginnen. Even later meten, want de chips zijn nu pas gezet.
                setTimeout(window.syncHeaderHeight, 60);
            }
        }
    }

    /**
     * Verwijdert een enkel filter via de chip en ververst de resultaten.
     */
    window.removeFilterByGuid = function(guid) {
        logDebug(`Verwijderen filter via chip: ${guid}`);
        
        const cb = overlay.querySelector(`input[type="checkbox"][value="${guid}"]`);
        if (cb) cb.checked = false;

        window.currentFilters = (window.currentFilters || []).filter(f => f !== guid);

        const btn = document.getElementById('filterBtn');
        if (window.currentFilters.length === 0) {
            btn.style.background = 'white';
            btn.style.color = '#333';
        }

        const selected = [];
        overlay.querySelectorAll('input[type="checkbox"]:checked').forEach(cb => {
            selected.push({ guid: cb.value, name: cb.parentElement.querySelector('label').innerText });
        });
        // Update BEIDE UI locaties bij handmatige verwijdering
        updateActiveFiltersUI(selected, 'both');

        // De zoekopdracht blijft staan: iemand die één filter weghaalt wil de
        // plaatsnaam er gewoon houden om zo een ander filter voor te zetten.
        window.performSearch(true);
    };

    window.onFilterChange = function() {
        const selected = [];
        overlay.querySelectorAll('input[type="checkbox"]:checked').forEach(cb => {
            selected.push({ guid: cb.value, name: cb.parentElement.querySelector('label').innerText });
        });
        // CRITICAL FIX: Update alleen de 'overlay', nog GEEN chips in de header
        updateActiveFiltersUI(selected, 'overlay'); 
    };

    overlay.querySelector('#svr-filter-apply-btn').onclick = function() {
        const selectedGuids = [];
        const selectedItems = [];
        overlay.querySelectorAll('input[type="checkbox"]:checked').forEach(cb => {
            selectedGuids.push(cb.value);
            selectedItems.push({ guid: cb.value, name: cb.parentElement.querySelector('label').innerText });
        });
        window.currentFilters = selectedGuids;

        const btn = document.getElementById('filterBtn');
        if (selectedGuids.length > 0) {
            btn.style.background = 'var(--svr-blue)';
            btn.style.color = 'white';
        } else {
            btn.style.background = 'white';
            btn.style.color = '#333';
        }

        // NU pas de header chips updaten
        updateActiveFiltersUI(selectedItems, 'header');

        window.closeFilterOverlay();

        // Filteren houdt de bestaande zoekopdracht aan. Zoek je op Deventer
        // en zet je daarna 'zwembad' aan, dan blijven de campings rond
        // Deventer staan in plaats van terug te vallen op de hele dataset
        // of de huidige locatie. Vroeger werd het zoekveld hier gewist,
        // waarna performSearch op een leeg veld naar de huidige positie
        // sprong en de zoekopdracht stilletjes verdween.
        window.performSearch(true);
    };

    // Wis filters functionaliteit
    window.resetFilters = function() {
        overlay.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = false);
        window.currentFilters = [];
        const btn = document.getElementById('filterBtn');
        btn.style.background = 'white';
        btn.style.color = '#333';

        // Leeg de UI overal
        updateActiveFiltersUI([], 'both');

        // CRITICAL: Clear cache to prevent "hanging" filter results
        localStorage.removeItem('svrc_cache_campsites');

        const expires = "; expires=Thu, 01 Jan 1970 00:00:00 GMT";
        document.cookie = "filters=[]; expires=" + expires + "; path=/; domain=svr.nl";

        // Reset URL hash
        if (window.location.hash.includes('detail/')) {
            // Keep detail view if that's what we are looking at
        } else {
            history.replaceState({ view: isListView ? 'list' : 'map' }, "", window.location.pathname);
        }

        window.closeFilterOverlay();
        // Ook bij 'Wis filters' blijft de zoekopdracht staan: filters
        // weghalen is geen verzoek om de plaatsnaam te vergeten. Vroeger
        // werd het zoekveld hier gewist en sprong performSearch op een leeg
        // veld naar de huidige positie.
        window.performSearch(true);
    };

    // Voeg click handler toe aan de reset knop
    overlay.querySelector('#svr-filter-reset-btn').onclick = window.resetFilters;

    window.fetchFilterData = fetchFilterData;

    // Start de navigatiepijltjes logica
    initFilterNav();

})();

// [SECTION: MOBILE_BOTTOM_SHEET]
// Mobiel bottom sheet (peek / half / vol). Volledig inklappen bestaat niet
// meer: de balk (peek) is de laagste stand en blijft altijd zichtbaar.
// Desktop blijft ongewijzigd: daar is het sheet display:none.
(function () {
    if (window.SVR_MOBILE_SHEET_READY) return;
    window.SVR_MOBILE_SHEET_READY = true;

    const sheet = document.getElementById('mobile-sheet');
    const backdrop = document.getElementById('sheet-backdrop');
    const handle = document.getElementById('sheet-handle');
    const header = document.getElementById('sheet-header');
    const listEl = document.getElementById('sheet-list');
    const titleEl = document.getElementById('sheet-title');
    if (!sheet || !handle || !header || !listEl) {
        console.warn('[SHEET] Elementen ontbreken, controller niet gestart.');
        return;
    }

    // Statische modus (v1.7.88): het sheet staat vast op 'half' — één
    // scherm met kaart + tegel-carousel, geen verticale beweging. Alle
    // dynamische code (slepen, snapstanden, backdrop) blijft aanwezig en
    // is met SHEET_STATIC = false weer volledig te activeren.
    const SHEET_STATIC = true;

    const IS_IOS = (/iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    const SNAP_ORDER = ['peek', 'half', 'vol'];
    // Geen backdrop bij 'half': die lag over de hele kaart en maakte die
    // donker zodra het sheet omhoog kwam. Alleen bij de volledig openstaande
    // lijst is een dimming nuttig, want dan is de lijst het scherm.
    const BACKDROP_SNAPS = ['vol'];

    // Marker-tap slide-only state (v1.7.176): scroll-snap conflict avoidance + hint suppression
    let markerSlideRaf = 0, markerSlideToken = 0, markerSlidePrevSnap = '', markerSlideActive = false;
    let suppressNextHint = false, pendingMarkerSlideCard = null, pendingMarkerSlideFromTap = false;
    let markerSlideExpectSettle = false, markerSlideSuppressTimer = 0;
    var MARKER_SLIDE_LOG = false;
    function mlog(){ try { if (MARKER_SLIDE_LOG) console.log.apply(console, ['[markerSlide]'].concat([].slice.call(arguments))); } catch (e) {} }

    let state = 'peek';           // huidige snap (op desktop onzichtbaar via CSS)
    let lastOpenSnap = 'peek';    // onthouden voor herstel na detail
    let stateBeforePanel = null;  // stand voor een detail-/filterpaneel
    let stateBeforePanelCard = null;  // actieve tegel van voor het paneel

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
    }

    // --- Meten van de snap-punten in px ---
    // De hoogte van het volledig openstaande sheet wordt aan het element
    // gemeten, zodat een calc() in de CSS niet uitgerekend hoeft te worden
    // en het sheet automatisch meebeweegt als de header groeit.
    function vh() {
        return window.innerHeight;
    }

    function sheetHeight() {
        return sheet.getBoundingClientRect().height || vh();
    }

    // De balk is geen vaste hoogte: hij is precies zo hoog als de app-header
    // (zoekveld + Android-statusbalk) MINUS de Android-navigatiebalk onderaan.
    // Zo tellen balk en navigatiebalk op tot dezelfde hoogte als de header
    // bovenaan, in plaats van dat de balk veel hoger is dan het zoekveld.
    //
    // De hoogte van de navigatiebalk haal je uit screen.height - innerHeight:
    // dat verschil is exact het stuk scherm onder het venster. env(safe-area-
    // inset-bottom) is hier niet bruikbaar: in de geïnstalleerde PWA geeft dat
    // 36px terwijl er 48px navigatiebalk zichtbaar is, dus de balk zou 12px te
    // hoog blijven. --header-height is wél een calc() en kan niet met parseFloat
    // gelezen worden; een onzichtbaar meetelement op <html> levert de px-waarde.
    // Dat element hangt bewust aan <html> en niet aan <body>, want body.has-filters
    // overschrijft --header-height daar met de hogere variant mét chipsbalk.
    const peekProbe = document.createElement('div');
    peekProbe.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;' +
        'pointer-events:none;padding-top:var(--header-height)';
    document.documentElement.appendChild(peekProbe);

    const safeAreaProbe = document.createElement('div');
    safeAreaProbe.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;' +
        'pointer-events:none;padding-bottom:env(safe-area-inset-bottom, 0px)';
    document.documentElement.appendChild(safeAreaProbe);

    let navBarPx = 0;

    function measureNavBar() {
        // Bij een openstaand toetsenbord is window.innerHeight niet verkleind
        // maar visualViewport wel; dan zou de balk steeds mee bewegen.
        if (window.visualViewport &&
            window.visualViewport.height < window.innerHeight - 1) return;
        const d = (window.screen.height || 0) - window.innerHeight;
        if (d >= 0 && d <= 160) navBarPx = d;
    }

    function syncPeekHeight() {
        measureNavBar();
        const headerPx = parseFloat(getComputedStyle(peekProbe).paddingTop) || 0;
        if (!headerPx) return;
        // Ondergrens 48px: handgreep en titel moeten erin passen, en op deze
        // telefoon is dit de waarde waarmee balk + navigatiebalk op 96px
        // uitkomen: het venster is ~4px korter dan de zichtbare navigatiebalk,
        // waardoor header − navBar op ~42px uitkomt. Bovengrens
        // 74px: de oude, hogere balk.
        const peek = Math.min(74, Math.max(48, Math.round(headerPx - navBarPx)));
        document.documentElement.style.setProperty('--sheet-peek', peek + 'px');
    }

    // sheetHeight() meet het element zelf. Het sheet loopt van
    // top: var(--header-height) tot bottom: 0, dus die hoogte is per definitie
    // de ruimte onder de header en volgt die automatisch.

    // --sheet-half en --sheet-peek staan als px in de CSS.
    function halfHeight() {
        const raw = getComputedStyle(document.documentElement)
            .getPropertyValue('--sheet-half').trim();
        const n = parseFloat(raw);
        return isNaN(n) ? 230 : n;
    }

    // Ook de balk is een vaste px-waarde.
    function peekHeight() {
        const raw = getComputedStyle(document.documentElement)
            .getPropertyValue('--sheet-peek').trim();
        const n = parseFloat(raw);
        return isNaN(n) ? 74 : n;
    }

    // Enige bron voor de snap-px'en: één keer vers meten per loslaat-/snap-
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

    // Hoogte die hoort bij precies één kaartje (zelfde formule als
    // fitHalfToCard), maar zonder de CSS-variabele te schrijven: puur meten,
    // zodat het doel vóór de animatie bekend is. Null als niet te meten.
    function measureHalfHeight(card) {
        const content = sheet.querySelector('.mobile-sheet-content');
        if (!content || !card) return null;
        const padTop = parseFloat(getComputedStyle(listEl).paddingTop) || 0;
        const tileVar = document.body.classList.contains('show-thumbnails') ? '--tile-h-on' : '--tile-h-off';
        const cardH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(tileVar)) || 128;
        // +12 onder de tegel: bewust meer dan de padding boven de tegel,
        // omdat de Android-navigatiebalk het onderste deel afdekt. Op iOS
        // komt daar de safe-area-inzet onderaan bij (34px op een iPhone met
        // notch): zonder die ruimte vallen de onderste hoeken van de tegel
        // in de afgeronde schermhoeken, want iOS kent geen navigatiebalk
        // die het sheet automatisch van de schermrand afhoudt. Android
        // houdt het bij de 12, want env(safe-area-inset-bottom) leest daar
        // 36px terwijl de navigatiebalk 48px afdekt (zie syncPeekHeight).
        const iosInset = IS_IOS ?
            (parseFloat(getComputedStyle(safeAreaProbe).paddingBottom) || 0) : 0;
        return Math.round(content.offsetTop + padTop + cardH + 12 + iosInset);
    }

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

    // --- Toestand toepassen ---
    // Volgorde is bewust: (1) doel vers meten, (2) animatie synchroon
    // starten (zelfde taak als de pointerup), (3) alle neveneffecten pas
    // na animation.finished in applySnapSideEffects. Zo kan er geen syn-
    // chrone werk meer tussen pointerup en het eerste bewogen frame staan.
    function applySnap(snap, opts) {
        const options = opts || {};
        if (snapOrderIndex(snap) < 0) snap = 'peek';
        if (SHEET_STATIC && !isDesktopView()) {
            snap = 'half';
            sheet.classList.add('is-static');
        }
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
    // geen animatie, anders vanuit animation.finished).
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

        // De locatieknop (huidige positie) is één van de actieknoppen en
        // staat altijd in de stack, ook in 'half' en 'vol'. De stack volgt
        // de sheetstand (zie .map-actions-stack in local_style.css).
        if (!isDesktopView() && typeof window.jQuery === 'function') {
            window.jQuery('#locateBtn').show();
        }
        document.body.classList.toggle('sheet-half', snap === 'half');
        document.body.classList.toggle('sheet-vol', snap === 'vol');

        if (!options.silent) {
            if (window.logDebug) logDebug('Sheet: ' + snap);
        }

        // De volle lijst begint normaal bovenaan. Anders sta je bij het
        // openen van 'vol' al halverwege een lijst die nog naar boven
        // moet, wat het terugvegen naar de kaart onnodig lastig maakt.
        // Uitzondering: is er een camping geselecteerd (marker-tap), dan
        // moet die blijven staan — anders verliest de gebruiker hem zodra
        // hij verder omhoog veegt.
        if (snap === 'vol' && listEl) {
            let activeCard = listEl.querySelector('.sheet-item-active');
            if (!activeCard) {
                // Selectie was gewist (via 'peek'): herstel hem
                // voor de eerst zichtbare tegel, zodat er in de volle lijst
                // ook altijd precies één tegel gemarkeerd is.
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
            var hasPendingSlide = !!(pendingMarkerSlideCard && pendingMarkerSlideCard.isConnected && pendingMarkerSlideFromTap);
            if (card && card.isConnected) {
                if (typeof window.syncMobileSelectionForCard === 'function') {
                    window.syncMobileSelectionForCard(card);
                }
                fitHalfToCard(card);
                if (hasPendingSlide) {
                    var slideCard = pendingMarkerSlideCard.isConnected ? pendingMarkerSlideCard : card;
                    pendingMarkerSlideCard = null;
                    pendingMarkerSlideFromTap = false;
                    mlog('applySnapSideEffects half hasPendingSlide true, card id', slideCard && slideCard.getAttribute('data-camping-id'));
                    cancelCarouselHint(false);
                    if (listEl.scrollWidth > listEl.clientWidth + 1 && slideCard.isConnected) {
                        try { markerTapSlideToCard(slideCard); } catch (e) { mlog('markerTapSlideToCard throw', e && e.message); clearMarkerSlideFlags(); }
                    } else {
                        (function(sc){
                            requestAnimationFrame(function(){
                                try { if (listEl && listEl.scrollWidth > listEl.clientWidth + 1) markerTapSlideToCard(sc); else { syncCarouselToCard(sc, false); clearMarkerSlideFlags(false); /* keep suppress for settle */ if (!markerSlideActive && !markerSlideExpectSettle) { clearMarkerSlideFlags(); scheduleCarouselHint(); } } } catch (e) { mlog('rAF slide throw', e && e.message); clearMarkerSlideFlags(); }
                            });
                        })(slideCard);
                    }
                } else {
                    syncCarouselToCard(card, false);
                    if (!markerSlideActive && !markerSlideExpectSettle && !suppressNextHint) {
                        // No pending marker slide: safe to clear, but not during marker lifecycle
                        clearMarkerSlideFlags();
                    }
                }
            }
            if (!hasPendingSlide && !markerSlideActive && !markerSlideExpectSettle && !suppressNextHint) {
                scheduleCarouselHint();
            } else {
                mlog('applySnapSideEffects half skip scheduleHint', {hasPending: hasPendingSlide, slideActive: markerSlideActive, expectSettle: markerSlideExpectSettle, suppress: suppressNextHint});
            }
        } else {
            if (snap === 'peek' || snap === 'vol') { mlog('applySnapSideEffects', snap, 'cancel hint+slide'); }
            cancelCarouselHint(false);
            cancelMarkerSlide(true);
            clearMarkerSlideFlags();
        }
        updateListTouchAction();
        // Help-overlay open tijdens een sheetbeweging? Bubbles opnieuw aan
        // de knoppen verankeren nu de stack op zijn nieuwe plek staat.
        const helpOverlay = document.getElementById('help-overlay');
        if (helpOverlay && helpOverlay.style.display === 'block' && typeof window.positionHelpItems === 'function') {
            // De stack-bottom-transitie (0,28s) is net gestart; pas daarna
            // staan de knoppen op hun definitieve plek.
            setTimeout(function () {
                if (helpOverlay.style.display === 'block') window.positionHelpItems();
            }, 340);
        }
    }

    // Het sheet kent geen verborgen stand meer: op mobiel is het altijd
    // minstens als balk (peek) aanwezig. Alleen op desktop is het er niet
    // (display:none), en dat is waar de bestaande isOpen()-checks op varen.
    function isOpen() {
        return !isDesktopView();
    }

    // Meet de hoogte die nodig is voor precies één kaartje: handgreep +
    // header + de padding boven het kaartje + het kaartje zelf. Zo staat er
    // nooit een stuk van de volgende camping onder, ongeacht hoe hoog dat
    // ene kaartje uitvalt (lange naam = twee regels). De waarde wordt op
    // :root gezet, zodat de CSS-transform, de snap-drempels en de
    // panInside-padding allemaal dezelfde waarde gebruiken.
    function fitHalfToCard(card) {
        document.documentElement.style.removeProperty('--sheet-half');
    }

    // Schuift de lijst zodat de bovenkant van `card` exact tegen de bovenkant
    // van het scrollgebied staat. Bewust op de werkelijke geometrie
    // (getBoundingClientRect) en niet op offsetTop: daarmee maakt het niet uit
    // wat de offsetParent is of hoeveel van het kaartje er zichtbaar is.
    function alignCardToTop(card) {
        if (!card || !listEl) return;
        const delta = card.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
        if (Math.abs(delta) < 1) return;
        listEl.scrollTop += delta;
    }

    // Het eerste kaartje dat net zichtbaar is, of anders het eerste kaartje.
    // Na een veeg terug vanaf de volle lijst kan de lijst namelijk gescrold
    // zijn; dan moet de tussenstand het kaartje onderaan het schermpje tonen,
    // niet het allereerste.
    function firstVisibleCard() {
        const listRect = listEl.getBoundingClientRect();
        const cards = listEl.querySelectorAll('.camping-card');
        for (const c of cards) {
            if (c.getBoundingClientRect().bottom > listRect.top + 1) return c;
        }
        return cards[0] || null;
    }

    // Zet --sheet-half op de hoogte voor precies één kaartje. Na een
    // marker-tap doet selectCampingOnMobile dat al voor het geselecteerde
    // kaartje, maar bij een veeg vanaf de balk stond de tussenstand nog op de
    // kale terugvalwaarde van 150px, waarvan een deel van de eerste tegel
    // af bleef. Een kaartje met drie regels tekst is ~170px hoog, dus dat is
    // geen theoretisch punt maar zichtbaar.
    function fitHalfToVisibleCard() {
        if (!listEl) return;
        const card = listEl.querySelector('.sheet-item-active') || firstVisibleCard();
        if (card) fitHalfToCard(card);
    }

    function carouselCards() {
        return listEl ? Array.prototype.slice.call(listEl.querySelectorAll('.camping-card')) : [];
    }

    function carouselPadLeft() {
        return listEl ? (parseFloat(getComputedStyle(listEl).paddingLeft) || 0) : 0;
    }

    function carouselIsHorizontal() {
        return !!listEl && listEl.scrollWidth > listEl.clientWidth + 1;
    }

    function carouselTargetForCard(card) {
        if (carouselIsHorizontal()) {
            return Math.max(0, card.offsetLeft - carouselPadLeft());
        }
        const padTop = listEl ? (parseFloat(getComputedStyle(listEl).paddingTop) || 0) : 0;
        return Math.max(0, card.offsetTop - padTop);
    }

    function carouselScrollPos() {
        if (!listEl) return 0;
        return carouselIsHorizontal() ? listEl.scrollLeft : listEl.scrollTop;
    }

    function nearestCarouselIndex() {
        const cards = carouselCards();
        if (!cards.length || !listEl) return -1;
        const target = carouselScrollPos();
        let best = 0;
        let bestDist = Infinity;
        cards.forEach(function (card, i) {
            const d = Math.abs(carouselTargetForCard(card) - target);
            if (d < bestDist) { bestDist = d; best = i; }
        });
        return best;
    }

    function prefersReducedMotion() {
        return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function clearMarkerSlideFlags(immediate) {
        if (markerSlideSuppressTimer) { try { clearTimeout(markerSlideSuppressTimer); } catch (e) {} markerSlideSuppressTimer = 0; }
        if (immediate === false) return;
        suppressNextHint = false;
        markerSlideExpectSettle = false;
        pendingMarkerSlideCard = null;
        pendingMarkerSlideFromTap = false;
        try { window.__markerSlideActive = false; window.__suppressNextHint = false; } catch (e) {}
    }

    function scheduleMarkerSlideSuppressTimeout() {
        if (markerSlideSuppressTimer) { try { clearTimeout(markerSlideSuppressTimer); } catch (e) {} }
        markerSlideSuppressTimer = setTimeout(function(){
            markerSlideSuppressTimer = 0;
            if (suppressNextHint) { mlog('suppress timeout fallback clearing'); }
            suppressNextHint = false; markerSlideExpectSettle = false;
            try { window.__suppressNextHint = false; } catch (e) {}
        }, 1800);
    }

    function cancelMarkerSlide(restoreSnap) {
        var shouldRestore = restoreSnap !== false;
        if (markerSlideRaf) { try { cancelAnimationFrame(markerSlideRaf); } catch (e) {} markerSlideRaf = 0; }
        markerSlideToken++;
        if (shouldRestore && markerSlideActive && listEl) {
            try { listEl.style.scrollSnapType = markerSlidePrevSnap; } catch (e) {}
        }
        markerSlideActive = false;
        markerSlidePrevSnap = '';
        try { window.__markerSlideActive = false; } catch (e) {}
        if (markerSlideSuppressTimer) { try { clearTimeout(markerSlideSuppressTimer); } catch (e) {} markerSlideSuppressTimer = 0; }
        mlog('slide cancel');
        suppressNextHint = false;
        markerSlideExpectSettle = false;
        pendingMarkerSlideCard = null;
        pendingMarkerSlideFromTap = false;
        try { window.__suppressNextHint = false; } catch (e) {}
    }

    function markerTapSlideToCard(targetCard) {
        if (!targetCard || !listEl || !targetCard.isConnected) { mlog('slide abort no card'); clearMarkerSlideFlags(); return; }
        if (!carouselIsHorizontal()) { syncCarouselToCard(targetCard, false); clearMarkerSlideFlags(); return; }

        var cards = carouselCards();
        var targetIdx = cards.indexOf(targetCard);
        if (targetIdx < 0) { mlog('slide abort card not in list'); syncCarouselToCard(targetCard, false); clearMarkerSlideFlags(); return; }

        var curIdx = nearestCarouselIndex();
        if (curIdx < 0) curIdx = 0;
        var d = Math.abs(targetIdx - curIdx);
        var dir = (targetIdx - curIdx) >= 0 ? 1 : -1;
        var targetPos = carouselTargetForCard(targetCard);
        var curPos = carouselScrollPos();

        if (d === 0 || Math.abs(curPos - targetPos) < 8) { mlog('slide skip d=0 curIdx', curIdx, 'targetIdx', targetIdx); clearMarkerSlideFlags(); syncCarouselToCard(targetCard, false); return; }

        if (prefersReducedMotion()) {
            mlog('slide reduced-motion instant', {curIdx: curIdx, targetIdx: targetIdx, d: d});
            cancelCarouselHint(false);
            cancelMarkerSlide(false);
            listEl.scrollTo({ left: targetPos, behavior: 'auto' });
            clearMarkerSlideFlags();
            return;
        }

        // Issue 2: distance-aware
        var startIdx, startPos, didJump = false;
        if (d === 1) { startIdx = curIdx; startPos = carouselTargetForCard(cards[startIdx]); }
        else if (d <= 3) { startIdx = curIdx; startPos = carouselTargetForCard(cards[startIdx]); }
        else {
            // d>3: jump 2 tiles before target on approach side, clamped
            var jumpIdx = dir > 0 ? targetIdx - 2 : targetIdx + 2;
            jumpIdx = Math.max(0, Math.min(cards.length - 1, jumpIdx));
            // never jump past target in wrong direction
            if (dir > 0 && jumpIdx > targetIdx) jumpIdx = targetIdx;
            if (dir < 0 && jumpIdx < targetIdx) jumpIdx = targetIdx;
            startIdx = jumpIdx;
            startPos = carouselTargetForCard(cards[startIdx]);
            didJump = true;
        }

        cancelCarouselHint(false);
        cancelMarkerSlide(false);
        suppressNextHint = true;
        markerSlideExpectSettle = true;
        try { window.__suppressNextHint = true; } catch (e) {}
        scheduleMarkerSlideSuppressTimeout();

        markerSlidePrevSnap = listEl.style.scrollSnapType || '';
        listEl.style.scrollSnapType = 'none';
        markerSlideActive = true;
        try { window.__markerSlideActive = true; } catch (e) {}
        var token = ++markerSlideToken;

        if (didJump && Math.abs(curPos - startPos) > 1) {
            mlog('slide jump', {curIdx: curIdx, targetIdx: targetIdx, d: d, dir: dir, jumpIdx: startIdx, from: Math.round(curPos), to: Math.round(startPos)});
            listEl.scrollTo({ left: startPos, behavior: 'auto' });
        }

        var distance = targetPos - startPos;
        var tilesAnimated = (didJump ? 2 : d);
        // clamp if near edges
        if (Math.abs(distance) < 1) {
            mlog('slide negligible distance after jump', {tilesAnimated: tilesAnimated});
            listEl.scrollTo({ left: targetPos, behavior: 'auto' });
            try { listEl.style.scrollSnapType = markerSlidePrevSnap; } catch (e) {}
            markerSlideActive = false;
            markerSlidePrevSnap = '';
            // keep suppression for settle that follows snap restore
            mlog('slide finish negligible -> expect settle, suppression kept');
            return;
        }

        var dur = 300;
        if (tilesAnimated === 1) dur = 300;
        else if (tilesAnimated === 2) dur = 380;
        else if (tilesAnimated === 3) dur = 420;
        else dur = 420; // fallback for edge clamp <2 runway

        mlog('slide start', {curIdx: curIdx, targetIdx: targetIdx, d: d, dir: dir, didJump: didJump, startIdx: startIdx, tilesAnimated: tilesAnimated, dur: dur, from: Math.round(startPos), to: Math.round(targetPos)});

        var t0 = performance.now();
        function easeOutCubic(t) { var t1 = t - 1; return t1 * t1 * t1 + 1; }
        function step(now) {
            if (token !== markerSlideToken || !markerSlideActive) return;
            var elapsed = now - t0;
            var p = elapsed >= dur ? 1 : elapsed / dur;
            var eased = easeOutCubic(p);
            var pos = startPos + distance * eased;
            if (listEl) listEl.scrollLeft = pos;
            if (p < 1) {
                markerSlideRaf = requestAnimationFrame(step);
            } else {
                if (listEl) listEl.scrollLeft = targetPos;
                try { if (listEl) listEl.style.scrollSnapType = markerSlidePrevSnap; } catch (e) {}
                markerSlideActive = false;
                markerSlidePrevSnap = '';
                markerSlideRaf = 0;
                try { window.__markerSlideActive = false; } catch (e) {}
                // DO NOT clear suppression here – let expected settle consume it, fallback timeout clears
                mlog('slide finish -> expect settle', {targetIdx: targetIdx, pos: Math.round(targetPos), suppressKept: suppressNextHint, expectSettle: markerSlideExpectSettle});
            }
        }
        markerSlideRaf = requestAnimationFrame(step);
    }

    function syncCarouselToCard(card, animate) {
        if (!listEl || !card) return;
        if (markerSlideActive) return;
        const target = carouselTargetForCard(card);
        const behavior = (animate && !prefersReducedMotion()) ? 'smooth' : 'auto';
        if (carouselIsHorizontal()) {
            listEl.scrollTo({ left: target, behavior: behavior });
        } else {
            listEl.scrollTo({ top: target, behavior: behavior });
        }
    }

    function pageCarousel(delta) {
        const cards = carouselCards();
        if (!cards.length) return;
        let idx = nearestCarouselIndex();
        if (idx < 0) idx = 0;
        idx = Math.max(0, Math.min(cards.length - 1, idx + delta));
        syncCarouselToCard(cards[idx], true);
    }

    function onCarouselSettled() {
        // Marker-tap slide programmatic scrolls must not be treated as user swipe
        if (markerSlideActive) { mlog('onCarouselSettled ignored - slide active'); return; }
        if (carouselHintPlaying) return;
        if (state !== 'half' || !listEl) return;

        if (markerSlideExpectSettle && suppressNextHint) {
            // this is the settle after marker slide finish – consume suppression, no hint
            mlog('onCarouselSettled marker-slide expected -> consuming suppression, no hint', {suppress: suppressNextHint});
            suppressNextHint = false;
            markerSlideExpectSettle = false;
            try { window.__suppressNextHint = false; } catch (e) {}
            if (markerSlideSuppressTimer) { try { clearTimeout(markerSlideSuppressTimer); } catch (e) {} markerSlideSuppressTimer = 0; }
            const cards = carouselCards();
            if (cards.length) {
                const idx = nearestCarouselIndex();
                const card = cards[Math.max(0, idx)];
                if (card) {
                    fitHalfToCard(card);
                    if (typeof window.syncMobileSelectionForCard === 'function') window.syncMobileSelectionForCard(card);
                }
            }
            return;
        }

        const cards = carouselCards();
        if (!cards.length) return;
        const idx = nearestCarouselIndex();
        const card = cards[Math.max(0, idx)];
        if (!card) return;
        fitHalfToCard(card);
        if (typeof window.syncMobileSelectionForCard === 'function') {
            window.syncMobileSelectionForCard(card);
        }
        mlog('onCarouselSettled normal -> schedule hint', {idx: idx});
        // Ook vanuit de settle plannen (niet alleen vanuit applySnap): zo
        // speelt de hint ook als 'half' zonder actieve tegel binnenkwam en
        // de selectie pas bij deze settle is bijgewerkt.
        scheduleCarouselHint();
    }

    // Eenmalige veeghint in de halve stand: de carousel schuift kort opzij en
    // terug (de chevrons op de actieve tegel pulseren mee via de CSS-klasse
    // 'carousel-hint'), zodat de gebruiker ziet dat er naast de tegel nog een
    // tegel ligt. Speelt alleen tot de gebruiker zelf horizontaal veegt;
    // daarna zet die veeg het vlaggetje hieronder. Tijdens de hint mag de
    // settle-handler de selectie niet bijwerken (zie onCarouselSettled).
    const CAROUSEL_HINT_SEEN_KEY = 'svrc_half_swipe_hint_seen_v2';
    let carouselHintPlaying = false;
    let carouselHintTimer = 0;
    let carouselHintTimers = [];
    let carouselHintStartPos = 0;
    let carouselHintPrevSnap = '';

    // Bewust sessionStorage i.p.v. localStorage: de hint mag bij een verse
    // appstart wél weer spelen. Met localStorage zette één horizontale veeg
    // (bijv. om de tegels te bekijken) het vlaggetje voorgoed, waarna een
    // koude start nooit meer een beweging liet zien.
    function carouselHintSeen() {
        try { return sessionStorage.getItem(CAROUSEL_HINT_SEEN_KEY) === '1'; } catch (e) { return false; }
    }

    function markCarouselHintSeen() {
        try { sessionStorage.setItem(CAROUSEL_HINT_SEEN_KEY, '1'); } catch (e) { /* geen sessionStorage: hint blijft terugkomen */ }
        cancelCarouselHint(false);
    }

    // Tijdens de hint moet scroll-snap even uit: met 'x mandatory' snapt elke
    // scrollTo naar een niet-snappositie (44px naast een tegel) direct terug
    // naar 0 — ook een instant scrollLeft. De snap gaat eraf vóór de eerste
    // heen-scroll en er weer op als de carousel terug op startPos staat.
    function restoreCarouselSnap() {
        if (listEl) listEl.style.scrollSnapType = carouselHintPrevSnap;
    }

    function cancelCarouselHint(restorePos) {
        if (carouselHintTimer) { clearTimeout(carouselHintTimer); carouselHintTimer = 0; }
        carouselHintTimers.forEach(function (t) { clearTimeout(t); });
        carouselHintTimers = [];
        if (listEl) listEl.classList.remove('carousel-hint');
        const wasPlaying = carouselHintPlaying;
        carouselHintPlaying = false;
        restoreCarouselSnap();
        if (restorePos && wasPlaying && listEl) {
            listEl.scrollTo({ left: carouselHintStartPos, behavior: 'auto' });
        }
        try { window.SVR_CANCEL_CAROUSEL_HINT = cancelCarouselHint; } catch (e) {}
    }
    try { window.SVR_CANCEL_CAROUSEL_HINT = cancelCarouselHint; } catch (e) {}

    function playCarouselHint(retriesDone) {
        carouselHintTimer = 0;
        retriesDone = retriesDone || 0;
        if (carouselHintSeen() || prefersReducedMotion()) return;
        if (state !== 'half' || !listEl || isDesktopView()) return;
        if (document.body.classList.contains('panel-open')) return;
        const cards = carouselCards();
        if (cards.length < 2) return;
        // Zonder actieve tegel (bijv. omhoog vegen vanuit 'peek', waar de
        // selectie gewist is) volstaat de eerste zichtbare tegel als basis:
        // de hint zelf raakt de selectie toch niet (zie onCarouselSettled).
        const activeCard = listEl.querySelector('.sheet-item-active') || firstVisibleCard();
        if (!activeCard) return;
        const idx = cards.indexOf(activeCard);
        if (idx < 0) return;
        const startPos = carouselTargetForCard(activeCard);
        // Ruime tolerantie: de snappositie op een echt toestel kan een paar
        // tientallen px naast carouselTargetForCard liggen. De heen-scroll
        // naar startPos + richting corrigeert dat vanzelf.
        if (Math.abs(carouselScrollPos() - startPos) > 80) {
            // Nog niet neergestreken (bijv. net geland na een koude start):
            // een paar keer opnieuw proberen i.p.v. de hint stilletjes te
            // laten vallen.
            if (retriesDone < 3) {
                carouselHintTimer = setTimeout(function () { playCarouselHint(retriesDone + 1); }, 400);
            }
            return;
        }
        const direction = idx < cards.length - 1 ? 1 : -1;
        const distance = 44;
        carouselHintStartPos = startPos;
        carouselHintPlaying = true;
        carouselHintPrevSnap = listEl.style.scrollSnapType || '';
        listEl.style.scrollSnapType = 'none';
        listEl.classList.add('carousel-hint');
        // Twee heen-en-weerbewegingen, zodat de hint ook opvalt als iemand
        // net even niet oplette bij de eerste.
        listEl.scrollTo({ left: startPos + direction * distance, behavior: 'smooth' });
        const step = function (fn, ms) {
            carouselHintTimers.push(setTimeout(function () {
                if (!carouselHintPlaying || !listEl) return;
                fn();
            }, ms));
        };
        step(function () { listEl.scrollTo({ left: startPos, behavior: 'smooth' }); }, 480);
        step(function () { listEl.scrollTo({ left: startPos + direction * distance, behavior: 'smooth' }); }, 980);
        step(function () { listEl.scrollTo({ left: startPos, behavior: 'smooth' }); }, 1480);
        step(function () {
            carouselHintPlaying = false;
            carouselHintTimers = [];
            if (listEl) listEl.classList.remove('carousel-hint');
            restoreCarouselSnap();
        }, 1980);
    }

    function scheduleCarouselHint() {
        if (markerSlideActive) { mlog('scheduleCarouselHint blocked - slide active', {suppress: suppressNextHint}); return; }
        if (suppressNextHint) {
            if (markerSlideExpectSettle) {
                // keep suppressed until expected settle is consumed, plus fallback already scheduled
                mlog('scheduleCarouselHint suppressed (marker-slide lifecycle, awaiting settle)');
                return;
            }
            mlog('scheduleCarouselHint suppressed one-shot consuming');
            suppressNextHint = false;
            try { window.__suppressNextHint = false; } catch (e) {}
            pendingMarkerSlideCard = null;
            pendingMarkerSlideFromTap = false;
            if (markerSlideSuppressTimer) { try { clearTimeout(markerSlideSuppressTimer); } catch (e) {} markerSlideSuppressTimer = 0; }
            return;
        }
        if (carouselHintPlaying) return;
        if (carouselHintTimer) clearTimeout(carouselHintTimer);
        mlog('scheduleCarouselHint scheduling playCarouselHint in 750ms');
        carouselHintTimer = setTimeout(function () { playCarouselHint(0); }, 750);
    }

    let carouselSettleTimer = 0;
    function scheduleCarouselSettled() {
        if (carouselSettleTimer) clearTimeout(carouselSettleTimer);
        carouselSettleTimer = setTimeout(function () {
            carouselSettleTimer = 0;
            onCarouselSettled();
        }, 140);
    }

    function open(snap) {
        if (isDesktopView()) return;
        const target = snap || lastOpenSnap || 'peek';
        applySnap(target);
    }

    // 'collapse' blijft als naam bestaan voor bestaande aanroepers, maar
    // betekent nu: terug naar de balk (peek), de laagste stand.
    function collapse(opts) {
        applySnap('peek', opts);
    }

    function toggle() {
        if (state === 'vol') applySnap('peek');
        else applySnap('vol');
    }

    function setTitle(text) {
        if (titleEl && text != null) titleEl.textContent = text;
    }

    // --- Slepen (pointer events, werkt voor touch én muis) ---
    let dragging = false;
    let startY = 0;
    let startX = 0;
    let dragFromList = false;
    let startTranslate = 0;
    let currentTranslate = 0;
    let lastDelta = 0;
    let pointerId = null;
    let dragAllowed = false;
    let dragHeight = 0;
    let dragFrame = 0;
    let velSamples = [];
    let lastMoveT = 0;
    let dragFrozen = false;   // lopende settle bij pointerdown bevroren

    // touch-action wordt bij het begin van een gebaar vastgelegd en kan niet per
    // richting verschillen. De lijst moet daarom altijd 'pan-y' staan zodat
    // hij kan scrollen, en wij staan de browser in de weg via touchmove:
    // als de lijst bovenaan staat en je omlaag veegt, blokkeren wij het
    // scrollen en sleept het sheet zichzelf (zie onTouchMove).
    function updateListTouchAction() {
        if (!listEl) return;
        if (state === 'half') {
            listEl.style.touchAction = 'pan-x';
            return;
        }
        const scrollable = listEl.scrollHeight > listEl.clientHeight + 1;
        const canScroll = scrollable && (state === 'vol');
        listEl.style.touchAction = canScroll ? 'pan-y' : 'none';
    }

    let touchStartY = 0;
    let touchStartX = 0;
    let touchStartScroll = 0;
    let suppressClickUntil = 0;
    let sheetTouchDir = null;
    let sheetTouchDy = 0;
    let sheetTouchDx = 0;
    let sheetTouchSamples = [];
    let sheetSwipeUpFired = false;
    let caretTapPendingDelta = 0;
    let caretTapPendingTopId = null;

    function getActiveTileIdForSwipe() {
        if (!listEl) return null;
        var active = listEl.querySelector('.sheet-item-active');
        if (active && active.getAttribute) return active.getAttribute('data-camping-id');
        var vis = firstVisibleCard();
        return vis && vis.getAttribute ? vis.getAttribute('data-camping-id') : null;
    }
    function openDetailFromSwipe(activeId) {
        if (!activeId) return false;
        if (typeof window.showSVRDetailPage !== 'function') return false;
        if (window.mobileDetailFloat && window.mobileDetailFloat.isOpen && window.mobileDetailFloat.isOpen()) return false;
        if (document.body.classList.contains('panel-open')) return false;
        if (isDesktopView()) return false;
        if (state !== 'half') return false;
        suppressClickUntil = Date.now() + 700;
        try { window.showSVRDetailPage(activeId, 'list'); } catch(e) { return false; }
        return true;
    }
    function estimateTouchUpVelocity(samples, upY) {
        if (!samples || samples.length < 2) return 0;
        var last = samples[samples.length - 1];
        var first = last;
        var windowStart = last[0] - 120;
        for (var i = 0; i < samples.length; i++) { if (samples[i][0] >= windowStart) { first = samples[i]; break; } }
        var dt = last[0] - first[0];
        if (dt < 20) return 0;
        var dy = (last[1] - first[1]);
        return dy / dt;
    }

    listEl.addEventListener('touchstart', function (e) {
        cancelCarouselHint(true);
        sheetTouchDir = null;
        sheetTouchDy = 0;
        sheetTouchDx = 0;
        sheetSwipeUpFired = false;
        sheetTouchSamples = [];
        caretTapPendingDelta = 0;
        caretTapPendingTopId = null;
        if (e.touches.length !== 1) { touchStartY = 0; touchStartX = 0; return; }
        touchStartY = e.touches[0].clientY;
        touchStartX = e.touches[0].clientX;
        touchStartScroll = carouselScrollPos();
        sheetTouchSamples.push([performance.now(), e.touches[0].clientY]);
        if (state === 'half' && !isDesktopView()) {
            caretTapPendingTopId = topCaretTapHit(touchStartX, touchStartY);
            if (!caretTapPendingTopId) caretTapPendingDelta = caretTapDelta(touchStartX, touchStartY);
        }
    }, { passive: true });

    // Blokkeer het native scrollen alleen wanneer het sheet zelf moet
    // reageren: lijst bovenaan én beweging naar beneden. In alle andere
    // gevallen laten wij de browser gewoon scrollen.
    // In half state touchAction pan-x laat horizontale swipe native lopen;
    // vertical swipe up wordt hier gelocked voor detail-open.
    listEl.addEventListener('touchmove', function (e) {
        if (e.touches.length !== 1 || touchStartY === 0) return;
        var curY = e.touches[0].clientY;
        var curX = e.touches[0].clientX;
        var dy = curY - touchStartY;
        var dx = curX - touchStartX;
        sheetTouchDy = dy;
        sheetTouchDx = dx;
        sheetTouchSamples.push([performance.now(), curY]);
        while (sheetTouchSamples.length && performance.now() - sheetTouchSamples[0][0] > 250) sheetTouchSamples.shift();
        if (!sheetTouchDir) {
            var absDx = Math.abs(dx), absDy = Math.abs(dy);
            if (absDx < 10 && absDy < 10) return;
            if (absDy > absDx * 1.2) sheetTouchDir = 'v';
            else if (absDx > absDy * 1.2) sheetTouchDir = 'h';
            else sheetTouchDir = null;
        }
        if (state === 'half' && sheetTouchDir === 'v' && dy < -12) {
            if (e.cancelable) e.preventDefault();
        }
        if (state === 'vol' && listEl.scrollTop <= 0 && dy > 0) {
            if (e.cancelable) e.preventDefault();
        }
    }, { passive: false });

    listEl.addEventListener('touchend', function (e) {
        if (!touchStartX || !e.changedTouches || !e.changedTouches.length) return;
        var endX = e.changedTouches[0].clientX;
        var endY = e.changedTouches[0].clientY;
        var dx = endX - touchStartX;
        var dy = endY - touchStartY;
        var velY = estimateTouchUpVelocity(sheetTouchSamples, endY);

        if (state === 'half' && Math.abs(dx) > 24) markCarouselHintSeen();

        var isHorizontal = sheetTouchDir === 'h' || (Math.abs(dx) > Math.abs(dy) * 1.3 && Math.abs(dx) > 8);
        var isVerticalUp = sheetTouchDir === 'v' || (sheetTouchDir === null && Math.abs(dy) > Math.abs(dx) * 1.5);
        isVerticalUp = isVerticalUp && dy < 0;

        if (state === 'half' && isVerticalUp && !isHorizontal) {
            var travelUp = Math.abs(dy);
            var fastUp = velY < -0.6 && travelUp > 20;
            if (travelUp >= 40 || fastUp) {
                var tid = getActiveTileIdForSwipe();
                if (tid) {
                    sheetSwipeUpFired = true;
                    caretTapPendingDelta = 0;
                    caretTapPendingTopId = null;
                    openDetailFromSwipe(tid);
                    touchStartY = 0; touchStartX = 0;
                    sheetTouchDir = null;
                    return;
                }
            }
        }

        if (state === 'half' && Math.abs(dx) < 10 && Math.abs(dy) < 10 && (caretTapPendingDelta || caretTapPendingTopId)) {
            var pendingTopId = caretTapPendingTopId;
            var pendingDelta = caretTapPendingDelta;
            caretTapPendingDelta = 0;
            caretTapPendingTopId = null;
            suppressClickUntil = Date.now() + 700;
            if (pendingTopId) {
                openDetailFromSwipe(pendingTopId);
            } else if (pendingDelta) {
                markCarouselHintSeen();
                pageCarousel(pendingDelta);
            }
            touchStartY = 0; touchStartX = 0;
            sheetTouchDir = null;
            return;
        }
        caretTapPendingDelta = 0;
        caretTapPendingTopId = null;

        if (state === 'half' && Math.abs(dx) > 10) suppressClickUntil = Date.now() + 450;
        if (!sheetSwipeUpFired && state === 'half' && Math.abs(dx) > 40 && Math.abs(carouselScrollPos() - touchStartScroll) < 10 && (sheetTouchDir === 'h' || sheetTouchDir === null)) {
            pageCarousel(dx < 0 ? 1 : -1);
        }
        touchStartY = 0; touchStartX = 0;
        sheetTouchDir = null;
    }, { passive: true });

    // Tik op een gele zijdriehoek van de actieve tegel paginaert één tegel.
    // De driehoeken zijn CSS-pseudo's (pointer-events:none) en maar ~10px
    // breed, dus hier een coördinaat-hit-test: de 10px-goot naast de tegel
    // (+2px marge) plus de 12px-padding binnen de tegelrand (24px breed
    // totaal), verticaal alleen rond het midden (±22px = het 22px-hoge
    // driehoekbandje plus padding). Daarachter ligt niets klikbaars
    // (geen thumbnail/naam/afstand/actieknoppen), en het buitendeel is tot
    // de viewport begrensd zodat een tik op het zichtbare stukje van de
    // buurtegel nooit gepikt wordt. Zelfde beschikbaarheid als de
    // driehoeken zelf: eerste tegel alleen rechts, laatste alleen links,
    // bij één resultaat geen.
    function caretTapDelta(clientX, clientY) {
        if (state !== 'half' || isDesktopView()) return 0;
        if (document.body.classList.contains('panel-open')) return 0;
        const cards = carouselCards();
        if (cards.length < 2) return 0;
        const activeCard = listEl.querySelector('.sheet-item-active');
        if (!activeCard) return 0;
        const idx = cards.indexOf(activeCard);
        if (idx < 0) return 0;
        const r = activeCard.getBoundingClientRect();
        const listRect = listEl.getBoundingClientRect();
        const cy = r.top + r.height / 2;
        if (Math.abs(clientY - cy) > 22) return 0;
        const gutter = 12;
        const innerPad = 12;
        const vw = window.innerWidth || document.documentElement.clientWidth;
        const canRight = idx < cards.length - 1;
        const canLeft = idx > 0;
        if (canRight && clientX > r.right - innerPad && clientX <= r.right + gutter && clientX <= vw) return 1;
        if (canLeft && clientX < r.left + innerPad && clientX >= r.left - gutter && clientX >= 0 && clientX >= listRect.left) return -1;
        return 0;
    }

    // Tik op de gele bovendriehoek (.svr-top-caret) opent het detail van de
    // actieve tegel — dezelfde actie als de swipe-up op de tegel. De
    // driehoek is een echte <span> maar heeft pointer-events:none, is
    // 22px breed x 10px hoog en zit 10px boven de tegel, dus ook hier een
    // coördinaat-hit-test. De zone (±28px breed rond het midden, 44px
    // hoog) zit alleen in de 12px-padding boven de tegel, begrensd tot het
    // zichtbare lijstgebied (linkerrand), zodat hij nooit de sheet-header
    // erboven kan raken. Zelfde beschikbaarheid als bij de zijdriehoeken:
    // alleen als er een actieve tegel is en de driehoek daar ook zichtbaar
    // is (body.sheet-half + niet-peek/detail-geopend dekt de CSS-regels af).
    function topCaretTapHit(clientX, clientY) {
        if (state !== 'half' || isDesktopView()) return null;
        if (document.body.classList.contains('panel-open')) return null;
        if (document.body.classList.contains('detail-sheet-open')) return null;
        const activeCard = listEl.querySelector('.sheet-item-active');
        if (!activeCard) return null;
        const caret = activeCard.querySelector('.svr-top-caret');
        if (!caret) return null;
        const cr = caret.getBoundingClientRect();
        if (!cr.width && !cr.height) return null;
        const listRect = listEl.getBoundingClientRect();
        const cx = cr.left + cr.width / 2;
        const cy = cr.top + cr.height / 2;
        if (Math.abs(clientY - cy) > 22) return null;
        if (clientX < cx - 28 || clientX > cx + 28) return null;
        if (clientX < listRect.left) return null;
        return activeCard.getAttribute('data-camping-id');
    }

    listEl.addEventListener('click', function (e) {
        if (Date.now() < suppressClickUntil) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        if (state === 'half' && !isDesktopView()) {
            const tid = topCaretTapHit(e.clientX, e.clientY);
            if (tid) {
                e.preventDefault();
                e.stopPropagation();
                openDetailFromSwipe(tid);
                return;
            }
            const delta = caretTapDelta(e.clientX, e.clientY);
            if (delta) {
                e.preventDefault();
                e.stopPropagation();
                markCarouselHintSeen();
                pageCarousel(delta);
            }
        }
        // Muisklik (geen voorafgaande touch): behoud de click-hit-test hierboven.
    }, true);

    // Handle/header swipe up to detail: same axis lock, works even when SHEET_STATIC=true
    (function addHeaderHandleSwipe(){
        var swipeEl = [handle, header];
        var hsx = 0, hsy = 0, hsDir = null, hsSamples = [], hsActive = false;
        function onHSTouchStart(ev){
            if (ev.touches.length !== 1) return;
            if (isDesktopView()) return;
            if (state !== 'half') { hsActive = false; return; }
            if (ev.target.closest && ev.target.closest('.sheet-btn')) return;
            hsx = ev.touches[0].clientX;
            hsy = ev.touches[0].clientY;
            hsDir = null;
            hsSamples = [[performance.now(), ev.touches[0].clientY]];
            hsActive = true;
        }
        function onHSTouchMove(ev){
            if (!hsActive || ev.touches.length !== 1) return;
            var curY = ev.touches[0].clientY, curX = ev.touches[0].clientX;
            var dy = curY - hsy, dx = curX - hsx;
            hsSamples.push([performance.now(), curY]);
            while (hsSamples.length && performance.now() - hsSamples[0][0] > 250) hsSamples.shift();
            if (!hsDir) {
                var ax = Math.abs(dx), ay = Math.abs(dy);
                if (ax < 10 && ay < 10) return;
                if (ay > ax * 1.2) hsDir = 'v';
                else if (ax > ay * 1.2) hsDir = 'h';
            }
            if (hsDir === 'v' && dy < -10 && state === 'half') {
                if (ev.cancelable) ev.preventDefault();
            }
        }
        function onHSTouchEnd(ev){
            if (!hsActive || !ev.changedTouches || !ev.changedTouches.length) { hsActive = false; hsDir = null; return; }
            var endY = ev.changedTouches[0].clientY, endX = ev.changedTouches[0].clientX;
            var dy = endY - hsy, dx = endX - hsx;
            var velY = estimateTouchUpVelocity(hsSamples, endY);
            var isVUp = (hsDir === 'v' || (hsDir === null && Math.abs(dy) > Math.abs(dx) * 1.5)) && dy < 0;
            var isH = hsDir === 'h';
            if (state === 'half' && isVUp && !isH) {
                var travelUp = Math.abs(dy);
                var fastUp = velY < -0.6 && travelUp > 20;
                if (travelUp >= 40 || fastUp) {
                    var tid = getActiveTileIdForSwipe();
                    if (tid) openDetailFromSwipe(tid);
                }
            }
            hsActive = false; hsDir = null;
        }
        swipeEl.forEach(function(el){
            if (!el) return;
            el.addEventListener('touchstart', onHSTouchStart, {passive:true});
            el.addEventListener('touchmove', onHSTouchMove, {passive:false});
            el.addEventListener('touchend', onHSTouchEnd, {passive:true});
        });
    })();

    function onPointerDown(e) {
        if (isDesktopView()) return;
        if (SHEET_STATIC) return;   // statisch sheet: geen verticale sleep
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

    function canStartDrag() {
        return dragAllowed;
    }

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
        }
    }

    function snapFromTranslate(translate, points) {
        const p = points || measureSnapPoints();
        if (p.h <= 0) return 'peek';

        // Drempels liggen midden tussen de opeenvolgende standen, niet op
        // vaste percentages van het scherm. Anders spring je door de korte
        // balkstand heen, want die is nauwelijks 6% van het scherm hoog.
        const midPeekHalf = (p.peek + p.half) / 2;
        const midHalfVol = (p.half + p.vol) / 2;

        // Een snelle veeg verplaatst precies één stand, zoals bij Komoot:
        // omhoog één niveau verder, omlaag één niveau terug. Zo komt een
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
    // voor het loslaten, dan is dit bewust een hold en de snelheid 0.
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

        // Doel + snelheid bepalen en de animatie in déze taak starten.
        // applySnap doet verder niets synchroons meer: neveneffecten lopen
        // pas na animation.finished.
        const upT = performance.now();
        const upY = (typeof e.clientY === 'number') ? e.clientY : null;
        const releaseVel = estimateReleaseVelocity(upT, upY);
        const points = measureSnapPoints();
        const targetSnap = snapFromTranslate(currentTranslate, points);
        applySnap(targetSnap, { velocity: releaseVel, perfStartT: upT, _points: points });
    }

    handle.addEventListener('pointerdown', onPointerDown);
    header.addEventListener('pointerdown', onPointerDown);
    // Vanaf de lijst alleen starten als de lijst bovenaan staat; marker-slide interrupt first
    listEl.addEventListener('pointerdown', function(e){ if (markerSlideActive) { cancelMarkerSlide(true); } onPointerDown(e); }, { passive: false });
    listEl.addEventListener('touchstart', function(){ if (markerSlideActive) cancelMarkerSlide(true); }, { passive: true });
    listEl.addEventListener('wheel', function(){ if (markerSlideActive) cancelMarkerSlide(true); }, { passive: true });
    listEl.addEventListener('scroll', updateListTouchAction, { passive: true });
    listEl.addEventListener('scroll', scheduleCarouselSettled, { passive: true });
    // Fase 2: een horizontale veeg op het foto-carrouselgebied moet straks alleen
    // de foto's scrollen; overal elders op de tegel juist de tegels pagineren.
    listEl.addEventListener('scrollend', onCarouselSettled);

    if (backdrop) {
        backdrop.addEventListener('click', function () { collapse(); });
    }

    // Bij schermrotatie opnieuw meten; houd de huidige snap.
    window.addEventListener('resize', function () {
        dragHeight = 0;
        const wasSettling = !!settleAnimation;
        cancelSettle();
        sheet.classList.remove('is-dragging');
        if (isDesktopView()) {
            // Naar desktop gewisseld: sheet netjes opruimen (CSS verbergt hem
            // daar; de body-klassen horen bij de mobiele standen)
            sheet.style.transform = '';
            document.body.classList.remove('sheet-peek', 'sheet-half', 'sheet-vol');
            return;
        }
        // De statusbalk- en navigatiebalk-inzet kan veranderen (rotatie, andere
        // navigatiemodus), dus de balkhoogte opnieuw uitrekenen voordat het
        // sheet op de juiste plek terechtkomt.
        syncPeekHeight();
        if (wasSettling) {
            // Animatie afgebroken door de resize: neveneffecten alsnog
            // synchroon afronden op de huidige stand.
            applySnap(state, { silent: true });
        } else {
            sheet.style.transform = '';
        }
    });

    // Start op peek (op desktop verbergt CSS het sheet).
    syncPeekHeight();
    applySnap('peek', { silent: true });

    // Onthoudt en herstelt de stand van het sheet over een paneel heen
    // (detailpagina, filters, favorieten): die klappen het sheet dicht om
    // ruimte te maken, maar de gebruiker wil daarna precies verder waar hij
    // was, inclusief de tussenstand met de geselecteerde camping.
    function rememberState() {
        if (isDesktopView()) return;
        stateBeforePanel = state;
        stateBeforePanelCard = listEl ? listEl.querySelector('.sheet-item-active') : null;
    }

    function restoreState() {
        if (isDesktopView() || !stateBeforePanel) return;
        const target = stateBeforePanel;
        const card = stateBeforePanelCard;
        stateBeforePanel = null;
        stateBeforePanelCard = null;
        if (state !== target) {
            applySnap(target);
            if (target === 'half' && card && card.isConnected) {
                fitHalfToCard(card);
                syncCarouselToCard(card, false);
                if (typeof window.syncMobileSelectionForCard === 'function') {
                    window.syncMobileSelectionForCard(card);
                }
            }
        }
    }

    // Publieke API voor de rest van de app
    window.mobileSheet = {
        open: open,
        collapse: collapse,
        toggle: toggle,
        setTitle: setTitle,
        applySnap: applySnap,
        fitHalfToCard: fitHalfToCard,
        alignCardToTop: alignCardToTop,
        syncCarousel: function () {
            const card = listEl.querySelector('.sheet-item-active') || firstVisibleCard();
            if (card && card.isConnected) syncCarouselToCard(card, false);
        },
        pageBy: pageCarousel,
        rememberState: rememberState,
        restoreState: restoreState,
        isOpen: isOpen,
        isStatic: function () { return SHEET_STATIC; },
        getState: function () { return state; },
        // marker-tap slide helpers (scoped to marker tap only)
        _setPendingMarkerSlide: function(card, fromTap){
            pendingMarkerSlideCard = card; pendingMarkerSlideFromTap = !!fromTap;
            if (fromTap) {
                suppressNextHint = true; markerSlideExpectSettle = true;
                try { window.__suppressNextHint = true; } catch (e) {}
                mlog('setPending fromMarkerTap true -> suppress set, expectSettle true', card && card.getAttribute('data-camping-id'));
                try { if (window.SVR_CANCEL_CAROUSEL_HINT) window.SVR_CANCEL_CAROUSEL_HINT(); } catch (e) {}
                scheduleMarkerSlideSuppressTimeout();
            }
        },
        _clearMarkerSlideFlags: function(){ clearMarkerSlideFlags(); },
        _cancelMarkerSlide: function(restore){ cancelMarkerSlide(restore); },
        _markerSlideToCard: function(card){ markerTapSlideToCard(card); },
        _cancelHint: function(){ try { cancelCarouselHint(false); mlog('cancelHint called'); } catch (e) {} }
    };
})();


// [SECTION: MOBILE_FLOAT_SHARED] reusable helpers for detail/fav/filter floating sheets (mobile)
(function(){
    if(window.SVR_FLOAT_SHARED_READY) return;
    window.SVR_FLOAT_SHARED_READY = true;
    function isDesktop(){ return typeof isDesktopView==='function'?isDesktopView():false; }
    function computeFloatHeight(){
        var vh=window.innerHeight||800; var hdrH=0,safe=0;
        try{ var hdrEl=document.querySelector('.svr-header'); if(hdrEl) hdrH=hdrEl.getBoundingClientRect().height||0; }catch(e){}
        if(!hdrH) hdrH=60;
        try{ safe=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-bottom'))||0; }catch(e){}
        var full=vh - hdrH - 8 - 12 - safe; if(full<260) full=260;
        document.documentElement.style.setProperty('--detail-half-h', Math.round(full)+'px');
        try{ document.documentElement.style.setProperty('--detail-full-h', Math.round(full)+'px'); }catch(e){}
        return Math.round(full);
    }
    function escDiv(s){ var d=document.createElement('div'); d.textContent=String(s||''); return d.innerHTML; }
    // backdrop-less: from task – no grey, no click-to-close via backdrop
    function syncBackdropNoop(){ /* favorites float intentionally has NO backdrop */ }
    window.SVR_FLOAT_SHARED = {
        computeHeight: computeFloatHeight,
        escDiv: escDiv,
        isDesktop: isDesktop,
        // openAnim/closeAnim: same WAAPI style as detail sheet (transform+opacity only)
        openAnim: function(el, onDone){
            var anim=null;
            try{
                anim=el.animate([{transform:'translateY(24px)', opacity:0},{transform:'translateY(0px)', opacity:1}],{duration:320,easing:'cubic-bezier(0.32,0.72,0,1)',fill:'both'});
            }catch(e){ anim=null; }
            if(anim && anim.finished) anim.finished.then(function(){ try{el.style.transform=''; el.style.opacity='';}catch(e){} if(onDone) onDone(); }).catch(function(){ if(onDone) onDone(); });
            else { if(onDone) setTimeout(onDone, 320); }
        },
        closeAnim: function(el, onDone){
            var anim=null;
            try{
                anim=el.animate([{transform:'translateY(0px)', opacity:1},{transform:'translateY(32px)', opacity:0}],{duration:280,easing:'cubic-bezier(0.32,0.72,0,1)',fill:'forwards'});
            }catch(e){ anim=null; }
            if(anim && anim.finished) anim.finished.then(function(){ if(onDone) onDone(); }).catch(function(){ if(onDone) onDone(); });
            else { setTimeout(function(){ if(onDone) onDone(); }, 30); }
            return anim;
        }
    };
})();

// [SECTION: MOBILE_FAVORITES_FLOAT] mobile floating sheet reusing MOBILE_FLOAT_SHARED
(function(){
    if(window.SVR_FAV_FLOAT_READY) return;
    window.SVR_FAV_FLOAT_READY = true;
    function qs(id){return document.getElementById(id);}
    var floatEl=null, scrollEl=null, headerEl=null;
    var isOpen=false, activeAnim=null, animGen=0;
    var pointerId=null, startY=0, currentDY=0, dragFrame=0, velSamples=[], dragActive=false;

    function isDesktop(){ return typeof isDesktopView==='function'?isDesktopView():false; }
    function ensureEls(){
        floatEl=qs('mobile-favorites-sheet');
        if(floatEl){ scrollEl=qs('mobile-favorites-scroll')||floatEl.querySelector('.mfs-scroll'); headerEl=qs('mobile-favorites-sheet-header')||floatEl.querySelector('.mfs-header');
            if(!scrollEl){ scrollEl=document.createElement('div'); scrollEl.id='mobile-favorites-scroll'; scrollEl.className='mfs-scroll mobile-favorites-scroll'; floatEl.appendChild(scrollEl); }
            if(!headerEl){ headerEl=document.createElement('div'); headerEl.id='mobile-favorites-sheet-header'; headerEl.className='mfs-header'; floatEl.insertBefore(headerEl, floatEl.firstChild); }
            return true;
        }
        return false;
    }
    function cancelAnim(){ animGen++; if(activeAnim){try{activeAnim.cancel();}catch(e){} activeAnim=null;} }
    function clearFloatStyles(){ if(!floatEl) return; try{ floatEl.getAnimations&&floatEl.getAnimations().forEach(function(a){try{a.cancel();}catch(e){}});}catch(e){} floatEl.style.removeProperty('transform'); floatEl.style.removeProperty('opacity'); floatEl.style.removeProperty('will-change'); floatEl.classList.remove('is-dragging'); }
    function computeHeight(){ return window.SVR_FLOAT_SHARED ? window.SVR_FLOAT_SHARED.computeHeight() : 400; }
    function escDiv(s){ var d=document.createElement('div'); d.textContent=String(s||''); return d.innerHTML; }

    function renderHeader(){
        if(!headerEl) return;
        headerEl.innerHTML='<div class="mfs-drag-handle" aria-hidden="true"></div><div class="mfs-header-row"><h3 class="mfs-h-title" style="display:inline-flex;align-items:baseline;gap:6px;">Favorieten <i class="fa-solid fa-heart" style="color:#c0392b;font-size:14px;line-height:1;"></i></h3></div>';
    }

    function renderBody(){
        if(!scrollEl) return;
        var favs=[]; try{ favs=typeof getFavoriteIds==='function'?getFavoriteIds():[]; }catch(e){}
        var campings=(window.staticCampsites||[]).filter(function(c){ return favs.indexOf(c.id)>=0; });
        if(campings.length===0){
            scrollEl.innerHTML='<div class="fav-empty">Nog geen favorieten. Tik op het hartje <i class="fa-regular fa-heart" style="color:#c0392b;"></i> "Favoriet" in een camping om favoriet te maken.</div>';
            return;
        }
        var html=campings.map(function(c){
            var g=c.geometry?c.geometry.coordinates:null; var lat=g?g[1]:null; var lng=g?g[0]:null;
            var name=c.properties?(c.properties.name||'Onbekende camping'):'Onbekende camping';
            var city=c.properties?(c.properties.city||''):'';
            var safeName=''; try{ safeName=btoa(unescape(encodeURIComponent(name))); }catch(e){}
            var favThumbUrl=thumbUrlFromFirstImage(c.properties?(c.properties.first_image||(Array.isArray(c.properties.images)?c.properties.images[0]:'')):'');
            var favThumbHtml=favThumbUrl?'<span class="card-thumb"><img src="'+escDiv(favThumbUrl)+'" alt="" loading="lazy" decoding="async" onerror="this.closest(\'.card-thumb\').remove()"></span>':'';
            return '<div class="camping-card" data-camping-id="'+escDiv(c.id)+'"><div class="card-body'+(favThumbUrl?' has-thumb':'')+'">'+favThumbHtml+'<h3 class="camping-name-link" onclick="window.openFavoriteDetail(\''+escDiv(c.id)+'\'); return false;">'+escDiv(name)+'</h3><div class="card-location"><i class="fa-solid fa-map-pin"></i> '+escDiv(city)+'</div></div><div class="camping-actions"><a href="#" class="action-btn btn-kaart" onclick="window.openFavoriteMap('+lat+','+lng+', \''+escDiv(c.id)+'\'); return false;"><i class="fa-solid fa-map"></i> KAART</a><a href="#" class="action-btn btn-route" onclick="window.openNavHelper('+lat+', '+lng+', \''+escDiv(safeName)+'\'); return false;"><i class="fa-solid fa-route"></i> ROUTE</a><a href="#" class="action-btn btn-info" onclick="window.openFavoriteDetail(\''+escDiv(c.id)+'\'); return false;"><i class="fa-solid fa-circle-info"></i> INFO</a></div></div>';
        }).join('');
        scrollEl.innerHTML='<div id="mobile-fav-list">'+html+'</div>';
        try{ scrollEl.scrollTop=0; }catch(e){}
    }

    function inLandscapeFloat(){ return !!(window.isLandscapeFloat && window.isLandscapeFloat()); }
    function openFloating(){
        if(isDesktop() && !inLandscapeFloat()) return false;
        if(!ensureEls()) return false;
        if(isOpen){ renderBody(); return true; }
        cancelAnim(); clearFloatStyles();
        try{ computeHeight(); }catch(e){}
        renderHeader(); renderBody();
        try{ floatEl.classList.add('is-open'); floatEl.style.visibility='visible'; floatEl.setAttribute('aria-hidden','false'); isOpen=true; document.body.classList.add('detail-sheet-open'); }catch(e){ isOpen=true; }
        try{
            // hide old overlay bottom sheet if present
            var old=document.getElementById('svr-favorites-overlay'); if(old){ old.classList.remove('open'); old.style.transform=''; old.style.transition=''; }
            // ensure NO shared backdrop: favorites float is backdrop-less
            var bd=document.getElementById('svr-filter-backdrop'); if(bd){ var fe=document.getElementById('svr-filter-overlay'); var filterOpen=fe&&fe.classList.contains('open'); if(!filterOpen){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } }
            if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
        }catch(e){}
        // WAAPI open (same as detail)
        try{
            var anim=floatEl.animate([{transform:'translateY(20px)', opacity:0},{transform:'translateY(0px)', opacity:1}],{duration:320,easing:'cubic-bezier(0.32,0.72,0,1)',fill:'both'});
            activeAnim=anim;
            var gen=animGen;
            anim.finished.then(function(){ if(gen!==animGen) return; activeAnim=null; try{floatEl.style.transform=''; floatEl.style.opacity='';}catch(e){} }).catch(function(){});
        }catch(e){}
        return true;
    }

    function closeFloating(opts){
        opts=opts||{}; if(!ensureEls()) return; if(!isOpen){ return; }
        cancelAnim(); dragActive=false; pointerId=null;
        var gen=animGen; var anim=null;
        try{
            anim=floatEl.animate([{transform:'translateY(0px)', opacity:1},{transform:'translateY(32px)', opacity:0}],{duration:280,easing:'cubic-bezier(0.32,0.72,0,1)',fill:'forwards'});
        }catch(e){ anim=null; }
        activeAnim=anim;
        var finish=function(){
            if(gen!==animGen) return; activeAnim=null;
            try{ if(anim) anim.cancel(); }catch(e){}
            clearFloatStyles();
            floatEl.classList.remove('is-open'); floatEl.style.visibility='hidden'; floatEl.setAttribute('aria-hidden','true');
            if(scrollEl){ try{scrollEl.scrollTop=0;}catch(e){} /* keep inner for reuse, clear only if needed */ }
            if(headerEl) headerEl.innerHTML='';
            document.body.classList.remove('detail-sheet-open');
            isOpen=false;
            // remove old overlay classes + ensure no backdrop remnants
            try{ var old=document.getElementById('svr-favorites-overlay'); if(old){ old.classList.remove('open'); old.style.transform=''; old.style.transition=''; } }catch(e){}
            try{ var bd=document.getElementById('svr-filter-backdrop'); if(bd){ var fe=document.getElementById('svr-filter-overlay'); var fOpen=fe&&fe.classList.contains('open'); if(!fOpen){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } } }catch(e){}
            if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
            if(!opts.silentHistory && history.state && history.state.view==='favorites'){ history.back(); }
        };
        if(anim && anim.finished) anim.finished.then(finish).catch(finish); else setTimeout(finish,30);
    }

    function hideImmediate(){
        if(!ensureEls()) return; cancelAnim(); clearFloatStyles();
        floatEl.classList.remove('is-open'); floatEl.style.visibility='hidden'; floatEl.setAttribute('aria-hidden','true');
        if(scrollEl){ try{scrollEl.scrollTop=0;}catch(e){} }
        if(headerEl) headerEl.innerHTML='';
        document.body.classList.remove('detail-sheet-open'); isOpen=false;
        try{ var old=document.getElementById('svr-favorites-overlay'); if(old){ old.classList.remove('open'); old.style.transform=''; old.style.transition=''; } }catch(e){}
        try{ var bd=document.getElementById('svr-filter-backdrop'); if(bd){ var fe=document.getElementById('svr-filter-overlay'); var fOpen=fe&&fe.classList.contains('open'); if(!fOpen){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } } }catch(e){}
        if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
    }

    // drag header -> swipe down only
    function startDrag(e){ startY=e.clientY; currentDY=0; pointerId=e.pointerId; velSamples=[]; dragActive=false; window.addEventListener('pointermove', onPointerMove, {passive:false}); window.addEventListener('pointerup', onPointerUp); window.addEventListener('pointercancel', onPointerUp); }
    function onPointerMove(e){
        if(pointerId!==null&&e.pointerId!==pointerId) return;
        var now=performance.now(); velSamples.push([now, e.clientY]); while(velSamples.length&&now-velSamples[0][0]>300) velSamples.shift();
        var dy=e.clientY-startY;
        if(!dragActive){ if(Math.abs(dy)<6) return; if(dy<0) return; }
        if(!dragActive){ dragActive=true; floatEl.classList.add('is-dragging'); try{ floatEl.setPointerCapture(pointerId);}catch(_){} }
        if(e.cancelable) e.preventDefault();
        currentDY=Math.max(0, dy);
        if(!dragFrame){ dragFrame=requestAnimationFrame(function(){ dragFrame=0; floatEl.style.transform='translateY('+currentDY+'px)'; }); }
    }
    function onPointerUp(){
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        var wasDragging=dragActive; dragActive=false; if(dragFrame){ cancelAnimationFrame(dragFrame); dragFrame=0; }
        try{ if(pointerId!==null) floatEl.releasePointerCapture(pointerId);}catch(_){} pointerId=null;
        if(floatEl) floatEl.classList.remove('is-dragging');
        if(!wasDragging) return;
        var threshold=90; var vel=0; if(velSamples.length>=2){ var last=velSamples[velSamples.length-1]; var first=velSamples[0]; var dt=last[0]-first[0]; if(dt>20) vel=(last[1]-first[1])/dt; }
        var shouldClose=currentDY>threshold||(vel>0.6&&currentDY>30);
        if(shouldClose){ closeFloating({silentHistory:false}); }
        else { floatEl.style.transition='transform 260ms cubic-bezier(0.32,0.72,0,1)'; floatEl.style.transform='translateY(0px)'; setTimeout(function(){ if(floatEl){ floatEl.style.transition=''; floatEl.style.transform=''; } },280); }
    }
    function initEvents(){
        if(!ensureEls()) return;
        headerEl.addEventListener('pointerdown', function(ev){
            if(!isOpen) return; if(ev.pointerType==='mouse'&&ev.button!==0) return;
            startDrag(ev);
        }, {passive:false});
        document.addEventListener('keydown', function(ev){ if(ev.key==='Escape'&&isOpen) closeFloating({silentHistory:false}); });
        window.addEventListener('resize', function(){ if(isOpen) computeHeight(); });
    }

    window.mobileFavoritesFloat={open:openFloating, close:closeFloating, hideImmediate:hideImmediate, isOpen:function(){return isOpen;}};
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', initEvents); else initEvents();
})();

// [SECTION: MOBILE_DETAIL_FLOAT] header/body/footer split
(function(){
    if(window.SVR_DETAIL_FLOAT_READY) return;
    window.SVR_DETAIL_FLOAT_READY = true;
    function qs(id){return document.getElementById(id);}
    var floatEl=null, scrollEl=null, headerEl=null, footerEl=null;
    var isOpen=false, currentId=null, tileRect=null, savedScrollPos=0, activeTileId=null, activeAnim=null, animGen=0, tileCardRef=null;
    var closing=false, lastCloseId=null, lastCloseAt=0;
    var pointerId=null, startY=0, currentDY=0, dragFrame=0, velSamples=[], dragActive=false;
    var lastTileMeta=null; // {name,city,dist,isFav,lat,lng,safeName,hasKaart}
    function ensureEls(){
        if(floatEl) { /* re-query in case header/footer were added after first cache */ }
        floatEl=qs('mobile-detail-sheet'); scrollEl=qs('mobile-detail-scroll'); headerEl=qs('mobile-detail-sheet-header'); footerEl=qs('mobile-detail-sheet-footer');
        // header/footer are new in 1.7.136 – be lenient if only core exists (fallback)
        if(floatEl&&scrollEl){ if(!headerEl){ headerEl=document.createElement('div'); headerEl.id='mobile-detail-sheet-header'; headerEl.className='mds-header'; if(floatEl.firstChild) floatEl.insertBefore(headerEl, floatEl.firstChild); else floatEl.appendChild(headerEl); } if(!footerEl){ footerEl=document.createElement('div'); footerEl.id='mobile-detail-sheet-footer'; footerEl.className='mds-footer'; floatEl.appendChild(footerEl); } return true; }
        return false;
    }
    function isDesktop(){ return typeof isDesktopView==='function'?isDesktopView():false; }
    function inLandscapeFloat(){ return !!(window.isLandscapeFloat && window.isLandscapeFloat()); }
    function getTileCard(id){
        if(inLandscapeFloat()){ var rl=qs('resultsList'); var rc=rl?rl.querySelector('[data-camping-id="'+id+'"]'):null; if(rc) return rc; }
        var list=qs('sheet-list'); var c=null; if(list) c=list.querySelector('[data-camping-id="'+id+'"]');
        if(c) return c;
        var fav=document.getElementById('favorites-container'); if(fav){
            var all=fav.querySelectorAll('.camping-card'); for(var i=0;i<all.length;i++){ var btn=all[i].querySelector('[onclick*="'+id+'"]'); if(btn) return all[i]; }
        }
        return null;
    }
    function measureRect(el){ if(!el) return null; var r=el.getBoundingClientRect(); if(!r||r.width<1) return null; return {top:r.top,left:r.left,width:r.width,height:r.height}; }
    function computeFull(){
        var vh=window.innerHeight||800; var hdrH=0,safe=0;
        try{ var hdrEl=document.querySelector('.svr-header'); if(hdrEl) hdrH=hdrEl.getBoundingClientRect().height||0; }catch(e){}
        if(!hdrH) hdrH=60;
        try{ safe=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-bottom'))||0; }catch(e){}
        var full=vh - hdrH - 8 - 12 - safe; if(full<260) full=260;
        document.documentElement.style.setProperty('--detail-half-h', Math.round(full)+'px');
        try{ document.documentElement.style.setProperty('--detail-full-h', Math.round(full)+'px'); }catch(e){}
        return Math.round(full);
    }
    function computeHalf(){ return computeFull(); }
    function computeDetailSize(){ return computeFull(); }
    function cancelAnim(){ animGen++; if(activeAnim){try{activeAnim.cancel();}catch(e){} activeAnim=null;} }
    function getTileRadius(){ var s=document.querySelector('#sheet-list .camping-card'); if(s){ var br=getComputedStyle(s).borderRadius; if(br&&br!=='0px') return br.split(' ')[0]; } return '12px'; }
    function clipForProgress(finalH,tileH,p,hasTile,radius){
        try{
        var rad=radius||'12px';
        if(!hasTile){ var insetBottom=(1-p)*100; return 'inset(0 0 '+insetBottom+'% 0 round '+rad+')'; }
        var th=Math.min(finalH, tileH||finalH); var topAtStart=finalH-th; var topNow=topAtStart*(1-p); var topPct=finalH>0?(topNow/finalH)*100:0;
        return 'inset('+topPct+'% 0 0 0 round '+rad+')';
        }catch(e){ return 'inset(0)'; }
    }
    function escDiv(s){ var d=document.createElement('div'); d.textContent=String(s||''); return d.innerHTML; }
    function esc(s){ var d=document.createElement('div'); d.textContent=String(s||''); return d.innerHTML; }

    function fullyRestoreTile(){
        try{
            if(tileCardRef){
                tileCardRef.classList.remove('detail-growing');
                tileCardRef.style.removeProperty('visibility'); tileCardRef.style.removeProperty('opacity');
                var cb=tileCardRef.querySelector('.card-body'); if(cb){ cb.style.removeProperty('opacity'); cb.style.removeProperty('visibility'); }
                var ca=tileCardRef.querySelector('.camping-actions'); if(ca){ ca.style.removeProperty('opacity'); ca.style.removeProperty('visibility'); }
                try{ tileCardRef.getAnimations&&tileCardRef.getAnimations().forEach(function(a){try{a.cancel();}catch(e){}});}catch(e){}
            }
            var list=qs('sheet-list');
            if(list){
                list.querySelectorAll('.camping-card.detail-growing').forEach(function(c){ c.classList.remove('detail-growing'); c.style.removeProperty('visibility'); c.style.removeProperty('opacity'); var b=c.querySelector('.card-body'); if(b){b.style.removeProperty('opacity');b.style.removeProperty('visibility');} var ac=c.querySelector('.camping-actions'); if(ac){ac.style.removeProperty('opacity');ac.style.removeProperty('visibility');} });
                list.querySelectorAll('.camping-card[style*="visibility"]').forEach(function(c){ if(c!==tileCardRef) c.style.removeProperty('visibility'); });
            }
        }catch(e){}
    }
    function clearFloatStyles(){
        if(!floatEl) return;
        try{ floatEl.getAnimations&&floatEl.getAnimations().forEach(function(a){try{a.cancel();}catch(e){}});}catch(e){}
        floatEl.style.removeProperty('clip-path'); floatEl.style.removeProperty('transform'); floatEl.style.removeProperty('opacity'); floatEl.style.removeProperty('will-change');
        floatEl.classList.remove('is-dragging');
    }
    function hideFloatImmediate(){
        if(!ensureEls()) return;
        cancelAnim(); clearFloatStyles();
        floatEl.classList.remove('is-open'); floatEl.style.visibility='hidden'; floatEl.setAttribute('aria-hidden','true');
        if(scrollEl){ try{scrollEl.scrollTop=0;}catch(e){} scrollEl.innerHTML=''; }
        if(headerEl) headerEl.innerHTML='';
        if(footerEl) footerEl.innerHTML='';
        fullyRestoreTile();
        document.body.classList.remove('detail-sheet-open');
        isOpen=false; closing=false; currentId=null; tileRect=null; tileCardRef=null; lastTileMeta=null;
        if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
    }

    function buildTileMetaFromCard(card, objectId){
        var meta={id:objectId,name:'',city:'',dist:'',isFav:false,lat:0,lng:0,safeName:'',hasKaart:false};
        try{
            if(!card) return meta;
            var cb=card.querySelector('.card-body');
            if(cb){
                var h3=cb.querySelector('h3'); if(h3) meta.name=h3.textContent.trim();
                var loc=cb.querySelector('.card-location'); if(loc) meta.city=loc.textContent.replace(/\s+/g,' ').trim();
                var distEl=cb.querySelector('.card-distance'); if(distEl) meta.dist=distEl.textContent.trim();
            }
            var bew=card.querySelector('.btn-bewaar'); if(bew){ meta.isFav=bew.classList.contains('is-favorite'); meta.hasKaart=false; } else { meta.hasKaart=!!card.querySelector('.btn-kaart'); }
        }catch(e){}
        var all=window.staticCampsites||[]; for(var i=0;i<all.length;i++){ if(all[i]&&all[i].id===objectId){ var co=all[i].geometry&&all[i].geometry.coordinates; if(co){ meta.lng=co[0]; meta.lat=co[1]; } if(all[i].properties&&all[i].properties.name) meta.name=meta.name||all[i].properties.name; if(all[i].properties&&all[i].properties.city) meta.city=meta.city||all[i].properties.city; break; } }
        try{ meta.safeName=btoa(unescape(encodeURIComponent(meta.name||''))); }catch(_){ meta.safeName=''; }
        if(typeof window.isSVRFavorite==='function') meta.isFav=window.isSVRFavorite(objectId);
        return meta;
    }

    function renderHeader(meta){
        if(!headerEl) return;
        var dragHandle='<div class="mds-drag-handle" aria-hidden="true"></div>';
        var nameHtml='<div class="mds-h-name">'+escDiv(meta.name||'Camping')+'</div>';
        // Mirror tile: location green pin + distance red pin with same icons/colors as tile
        var cityHtml=meta.city?'<div class="mds-h-city"><i class="fa-solid fa-map-pin"></i> '+escDiv(meta.city)+'</div>':'';
        var distHtml='';
        if(meta.dist){
            // meta.dist is already "Afstand: X km" text from tile – keep it but ensure red pin
            var dTxt=String(meta.dist);
            if(dTxt.toLowerCase().indexOf('afstand')===-1 && /\d/.test(dTxt)) dTxt='Afstand: '+dTxt;
            distHtml='<div class="mds-h-dist"><i class="fa-solid fa-map-pin"></i> '+escDiv(dTxt)+'</div>';
        }
        headerEl.innerHTML='<div class="mds-header-inner">'+dragHandle+'<div class="mds-header-row"><div class="mds-h-text">'+nameHtml+cityHtml+distHtml+'</div></div></div>';
    }

    function renderFooter(meta){
        if(!footerEl) return;
        var fav=meta.isFav;
        var bewHtml;
        if(meta.hasKaart){
            bewHtml='<a href="#" class="action-btn btn-kaart" onclick="window.openFavoriteMap('+meta.lat+','+meta.lng+', \''+esc(meta.id)+'\'); return false;"><i class="fa-solid fa-map"></i> KAART</a>';
        }else{
            bewHtml='<a href="#" class="action-btn btn-bewaar'+(fav?' is-favorite':'')+'" data-favorite-id="'+esc(meta.id)+'" aria-pressed="'+fav+'" title="Favoriet" onclick="window.toggleSVRFavorite(\''+esc(meta.id)+'\'); return false;"><i class="'+(fav?'fa-solid':'fa-regular')+' fa-heart"></i> FAVORIET</a>';
        }
        var routeHtml='<a href="#" class="action-btn btn-route" onclick="window.openNavHelper('+meta.lat+', '+meta.lng+', \''+esc(meta.safeName)+'\'); return false;"><i class="fa-solid fa-route"></i> ROUTE</a>';
        var closeHtml='<a href="#" class="action-btn btn-sluiten" onclick="window.handleDetailBack(); return false;"><i class="fa-solid fa-xmark"></i> SLUITEN</a>';
        footerEl.innerHTML='<div class="camping-actions">'+bewHtml+routeHtml+closeHtml+'</div>';
    }

    function openFloating(objectId){
      try{
        if(isDesktop() && !inLandscapeFloat()) return false;
        if(!ensureEls()) return false;
        if(isOpen && currentId===objectId && !closing) return true;
        closing=false;
        cancelAnim(); fullyRestoreTile(); clearFloatStyles();
        currentId=objectId; var id=objectId;
        var tileCard=getTileCard(id);
        var tileR=tileCard?measureRect(tileCard):null; tileRect=tileR; tileCardRef=tileCard||null;
        var listEl=qs('sheet-list');
        if(listEl){
            try{ savedScrollPos = listEl.scrollWidth>listEl.clientWidth ? listEl.scrollLeft : listEl.scrollTop; }catch(e){ savedScrollPos=0; }
            var active=listEl.querySelector('.sheet-item-active'); activeTileId=active?active.getAttribute('data-camping-id'):id;
        }
        if(inLandscapeFloat()){ var rlEl=qs('list-container'); if(rlEl){ try{ savedScrollPos=rlEl.scrollTop; }catch(e){ savedScrollPos=0; } } }
        if(window.mobileSheet && window.mobileSheet.rememberState) try{ window.mobileSheet.rememberState(); }catch(e){}
        try{ document.body.classList.add('detail-sheet-open'); }catch(e){}

        var meta=buildTileMetaFromCard(tileCard, id);
        if(!meta.name){
            var allM=window.staticCampsites||[]; for(var j=0;j<allM.length;j++){ if(allM[j]&&allM[j].id===id){ meta.name=(allM[j].properties&&allM[j].properties.name)||'Camping laden...'; meta.city=(allM[j].properties&&allM[j].properties.city)||''; var co=allM[j].geometry&&allM[j].geometry.coordinates; if(co){meta.lng=co[0]; meta.lat=co[1];} break; } }
        }
        lastTileMeta=meta;
        try{ renderHeader(meta); }catch(e){ console.warn('mds header', e); }
        try{ renderFooter(meta); }catch(e){ console.warn('mds footer', e); }

        try{
            scrollEl.innerHTML='<div class="detail-skeleton-loading" style="padding:16px"><div style="height:14px;background:#eee;border-radius:6px;margin:10px 0;width:90%"></div><div style="height:14px;background:#eee;border-radius:6px;margin:10px 0;width:70%"></div><div style="height:120px;background:#eee;border-radius:8px;margin:16px 0"></div></div>';
            scrollEl.scrollTop=0;
        }catch(e){}
        try{ computeHalf(); }catch(e){}
        var br=getTileRadius(); var finalH=0;
        try{
            floatEl.style.visibility='hidden'; floatEl.classList.add('is-open'); void floatEl.offsetWidth;
            finalH=floatEl.getBoundingClientRect().height||0; floatEl.classList.remove('is-open'); floatEl.style.visibility='';
        }catch(e){ finalH=0; }
        if(!finalH || finalH<100){ var vh=window.innerHeight||800; finalH=Math.round(vh*0.58); }
        var lfDetail=inLandscapeFloat();
        if(tileCard && !lfDetail) try{ tileCard.classList.add('detail-growing'); }catch(e){}
        if(lfDetail && tileCard){ try{ tileCard.classList.add('sheet-item-active'); var _mk=(typeof findMarkerById==='function')?findMarkerById(id):null; if(_mk && typeof setSelectedCamping==='function') setSelectedCamping(_mk); }catch(e){} }
        // ---- FIX: synchronous visible open FIRST - Samsung Chrome can stall WAAPI clip-path ----
        // Make sheet visible immediately so user sees progress even if animation errors
        try{
            floatEl.classList.add('is-open');
            floatEl.style.visibility='visible';
            floatEl.setAttribute('aria-hidden','false');
            isOpen=true;
        }catch(e){ isOpen=true; }
        // Start detail fetch immediately (doesn't wait for anim)
        try{ renderDetailIntoFloatReal(id); }catch(e){ console.warn('renderDetail err', e); }
        var duration=360; var easing='cubic-bezier(0.32,0.72,0,1)'; var gen=animGen; var anim=null;
        try{
            // Only use transform+opacity anim, skip clip-path for hang safety (keep yellow border via outline)
            anim=floatEl.animate([
                {transform:'translateY(20px)', opacity:0},
                {transform:'translateY(0px)', opacity:1}
            ],{duration:duration,easing:easing,fill:'both'});
        }catch(e){ anim=null; }
        activeAnim=anim;
        var onOpened=function(){
            if(gen!==animGen) return; activeAnim=null;
            try{ floatEl.style.clipPath=''; floatEl.style.transform=''; floatEl.style.opacity=''; floatEl.style.willChange=''; }catch(e){}
            if(tileCard && !lfDetail){ try{ tileCard.style.visibility='hidden'; }catch(e){} }
            if(lfDetail && tileCard){ try{ tileCard.style.visibility=''; tileCard.classList.remove('detail-growing'); tileCard.classList.add('sheet-item-active'); }catch(e){} }
        };
        if(anim && anim.finished){ anim.finished.then(onOpened).catch(function(){ onOpened(); }); }else{ setTimeout(onOpened,360); }
        return true;
      }catch(e){
        console.error('openFloating fatal', e);
        try{
          if(ensureEls()){
            floatEl.classList.add('is-open'); floatEl.style.visibility='visible'; floatEl.setAttribute('aria-hidden','false'); isOpen=true;
            renderDetailIntoFloatReal(objectId);
          }
        }catch(_){}
        return false;
      }
    }

    function buildBodyHtml(objectId, p, lat, lng, phone, email, url, adres, zipCity, country, description, facList, images, tariffs, canReserve, apiBase){
        function esc2(s){ var d=document.createElement('div'); d.textContent=String(s||''); return d.innerHTML; }
        function cleanDetailDescription(raw, name){
            var nameCmp=String(name||'').trim().replace(/\s+/g,' ').toLowerCase();
            var s=String(raw||'').replace(/<br\s*\/?>/gi,'<br>'); var blocks=s.split('<br>').map(function(b){return b.replace(/&nbsp;/gi,' ').trim();}).filter(Boolean);
            var favIdx=blocks.findIndex(function(b){return b.toLowerCase().replace(/\s+/g,' ') === 'favoriet';});
            if(favIdx>0){ var end=favIdx; for(var i=favIdx+1;i<blocks.length;i++){ if(blocks[i].toLowerCase().replace(/\s+/g,' ')===nameCmp||blocks[i].toLowerCase().replace(/\s+/g,' ')==='favoriet') end=i; else break; } blocks=blocks.slice(end+1); }
            var out=blocks[0]||''; for(var j=1;j<blocks.length;j++){ var b=blocks[j]; out+=(b.charAt(0)==='-'?'<br>':'<br><br>')+b; } return out;
        }
        function toDMS(coord,isLat){ var abs=Math.abs(coord); var d=Math.floor(abs); var mFloat=(abs-d)*60; var m=Math.floor(mFloat); var s=Math.round((mFloat-m)*60); var dir=isLat?(coord>=0?'N':'S'):(coord>=0?'E':'W'); return d+'° '+m+"' "+s+'" '+dir; }
        var COIN_SVG=function(n){var h='';for(var i=0;i<n;i++) h+='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" style="width:24px;display:inline;fill:#FDCC01;margin-top:-4px;"><path fill-rule="evenodd" d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25Zm-1.902 7.098a3.75 3.75 0 0 1 3.903-.884.75.75 0 1 0 .498-1.415A5.25 5.25 0 0 0 8.005 9.75H7.5a.75.75 0 0 0 0 1.5h.054a5.281 5.281 0 0 0 0 1.5H7.5a.75.75 0 0 0 0 1.5h.505a5.25 5.25 0 0 0 6.494 2.701.75.75 0 1 0-.498-1.415 3.75 3.75 0 0 1-4.252-1.286h3.001a.75.75 0 0 0 0-1.5H9.075a3.77 3.77 0 0 1 0-1.5h3.675a.75.75 0 0 0 0-1.5h-3c.105-.14.221-.274.348-.402Z" clip-rule="evenodd"></path></svg>'; return h;};
        var catCoins=function(v){return COIN_SVG(Math.max(0,parseInt(v)||0));};
        var mainTariffKeys=['Laagseizoen','Hoogseizoen','Gehele Seizoen']; var tariffValues=[],otherTariffs=[],tariffHeader='Normaal';
        Object.keys(tariffs).forEach(function(k){var v=tariffs[k]; if(mainTariffKeys.indexOf(k)!==-1){tariffValues.push({key:k,val:String(v==null?'':v)});} else if(String(k).toLowerCase()==='overige tarieven'){tariffHeader=String(v==null?'Normaal':v);} else {otherTariffs.push({key:k,val:String(v==null?'':v)});}});
        var formatPrice=function(v){v=String(v||'').trim(); if(!v) return ''; if(v.indexOf('€')!==-1||v.indexOf('EUR')!==-1) return v; return /^[\d.,]+$/.test(v)?'€ '+v:v;};
        var overigeCell=function(v){v=String(v||'').trim(); if(!v) return '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2f9e44" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;"><path d="M4 12.5l5 5L20 6.5"/></svg>'; return esc2(formatPrice(v));};
        var reserveForm=canReserve?'<div class="card p-2 border-radius" id="aanvraag">'
            +'<p class="p-0 pt-0 m-0 pb-0 text-center"><span class="text-center mx-auto befalow" style="font-size: 33px; text-transform: capitalize; padding: 2rem; line-height: 5rem; font-family: Befalow, sans-serif !important;">Reserveringsaanvraag</span></p>'
            +'<p>U kunt bij deze camping direct een reserveringsaanvraag doen. De camping neemt dan zo spoedig mogelijk contact met u op.<br><br><strong>Let op:</strong><br>Dit is geen definitieve reservering.</p>'
            +'<div class="row"><div class="col-sm-6 text-center"><h3 class="befalow" style="font-family: Befalow, sans-serif !important; font-size: 20px;">Aankomstdatum</h3><input type="date" oninput="window.validateReserveringForm()" id="start_date" class="form-control"></div><div class="col-sm-6 text-center"><h3 class="befalow" style="font-family: Befalow, sans-serif !important; font-size: 20px;">Vertrekdatum</h3><input type="date" oninput="window.validateReserveringForm()" id="end_date" class="form-control"></div></div>'
            +'<div class="row"><div class="col-sm-6"><small>Contact Naam:</small><br><div class="input-group"><input type="text" oninput="window.validateReserveringForm()" id="contact_name" class="form-control"></div></div><div class="col-sm-6"><small>Contact mailadres:</small><br><div class="input-group"><input type="text" style="text-transform: lowercase;" oninput="window.validateReserveringForm()" id="contact_email" class="form-control"></div></div></div>'
            +'<div class="row"><div class="col-sm-6"><small>Aantal personen:</small><br><div class="input-group"><input type="number" min="1" oninput="window.validateReserveringForm()" id="persons" class="form-control" value="1"></div></div><div class="col-sm-6"><small>Contact telefoonnummer:</small><br><div class="input-group"><input type="text" id="contact_phone" oninput="window.validateReserveringForm()" class="form-control"></div></div></div>'
            +'<small> Met welk kampeermiddel komt u?</small><select class="form-select" id="kampeermiddel"><option>Caravan</option><option>Camper</option><option>Tent</option><option>Vouwwagen</option><option>Anders</option></select>'
            +'<small> Neemt u een huisdier mee?</small><select class="form-select" id="huisdier"><option>Nee</option><option>Ja, 1 hond</option><option>Ja, 2 honden</option><option>Ja, ander dier</option></select>'
            +'<small>Donateursnummer</small><input type="text" class="form-control" id="donateursnummer"><hr><small class="mt-4">Opmerkingen:</small><textarea class="form-control" id="notes" rows="4"></textarea><br>'
            +'<button disabled="" class="btn btn-svr-blue border-radius" id="send_button" onclick="window.detailReserveringSubmit(\''+esc2(email)+'\', \''+esc2(p.name||'')+'\')">Reservering aanvragen</button></div>' : '';
        var bodyParts=[];
        // Mobile sheet variant: omit first section (veeg-yellow name block + Favoriet button). Directly start with description card
        bodyParts.push('<div class="container-fluid pt-0"><div class="row"><div class="col-sm-8 p-4 pt-2">');
        bodyParts.push('<div class="card p-3 fw-light" style="display: block; border-radius: 0 15px 15px 0; border: 1px solid rgba(0,0,0,.1); font-size: 12pt; background-color: white; color: #2e2e2e;">');
        if(description && String(description).trim()){ bodyParts.push(cleanDetailDescription(String(description).trim(), p.name||'')); } else { bodyParts.push('<p style="color:#888">Geen beschrijving beschikbaar.</p>'); }
        bodyParts.push('</div>');
        if(facList.length>0){
            bodyParts.push('<div class="p-3"><div class="row"><div class="col-sm-12"><div class="p-2" style="background-color:#FDCC01; padding: 4px 16px !important; min-height: 32px; display:flex; align-items:center;"><h5 style="margin:0; font-weight:400; font-family: Befalow, sans-serif; font-size: 24px; line-height: 1.1;">Faciliteiten:</h5></div><div class="row w-100">');
            var mid=Math.ceil(facList.length/2); [facList.slice(0,mid), facList.slice(mid)].forEach(function(col){ if(col.length===0) return; bodyParts.push('<div class="restorelines col-sm-6">'+col.map(function(f){return '- '+f+' <br>';}).join('\n')+'</div>'); });
            bodyParts.push('</div></div></div></div>');
        }
        if(images.length>0){
            bodyParts.push('<div class="swiper svr-detail-swiper" style="width: 100%; height: 240px; background: rgb(248, 248, 248); position: relative; touch-action: pan-y; overflow: hidden; margin-bottom: 20px;"><div class="swiper-wrapper">'+images.map(function(img){ return '<div class="swiper-slide" style="display: flex; align-items: center; justify-content: center; width: 100%; height: 100%;"><img src="'+esc2(img)+'" loading="lazy" style="max-width: 100%; max-height: 100%; object-fit: contain;"></div>'; }).join('')+'</div><div class="swiper-pagination"></div><div class="swiper-button-prev"></div><div class="swiper-button-next"></div></div>');
        }
        bodyParts.push('<div class="row"></div>');
        if(tariffValues.length>0 || otherTariffs.length>0){
            bodyParts.push('<div class="p-2 object_pricing" style="font-size: 19px;">');
            if(tariffValues.length>0){ bodyParts.push('<br><strong>Tarief</strong><br>'); tariffValues.forEach(function(t){ bodyParts.push('- '+esc2(t.key)+': '+(formatPrice(t.val)?esc2(formatPrice(t.val)):'&nbsp;')+'<br>'); }); bodyParts.push('<br>'); }
            if(otherTariffs.length>0){ bodyParts.push('<table><tbody><tr><td style="width:380px"><p style="margin:0;font-weight:bold;"><strong>Overige Tarieven</strong></p></td><td style="width:50px; text-align: right; margin-right: 1em;">'+esc2(tariffHeader)+'</td></tr>'); otherTariffs.forEach(function(t){ bodyParts.push('<tr><td style="width:380px">- '+esc2(t.key)+'</td><td style="width:50px; text-align: right; margin-right: 1em;">'+overigeCell(t.val)+'</td><td style="width:50px; text-align: right; margin-right: 1em;"></td></tr>'); }); bodyParts.push('</tbody></table>'); }
            bodyParts.push('</div>');
        }
        var catLaag=parseInt(p.tar_cat_laag)||0, catHoog=parseInt(p.tar_cat_hoog)||0;
        if(catLaag>0 || catHoog>0){
            var infoText='<strong>Richttarief p.n. (2 pers.)</strong><br>NL: L €21,90 / H €22,90<br>Buitenland: L €28 / H €30 <br>Incl. kampeermiddel, 4 kWh elektra douche & wifi. <br>Excl. toeristenbelasting & huisdier';
            bodyParts.push('<div class="p-2 mt-4"><strong style="font-weight:500;">SVR-richttarief categorie <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#FDCC01" style="display: inline; width: 22px; height: 22px; margin-top: -3px; vertical-align: middle; filter: drop-shadow(0 0 0 #FDCC01);" data-bs-toggle="tooltip" data-bs-custom-class="popover-left" data-bs-html="true" title="'+esc2(infoText).replace(/"/g,'&quot;')+'"><path fill-rule="evenodd" d="M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12Zm11.378-3.917c-.89-.777-2.366-.777-3.255 0a.75.75 0 0 1-.988-1.129c1.454-1.272 3.776-1.272 5.23 0 1.513 1.324 1.513 3.518 0 4.842a3.75 3.75 0 0 1-.837.552c-.676.328-1.028.774-1.028 1.152v.75a.75.75 0 0 1-1.5 0v-.75c0-1.279 1.06-2.107 1.875-2.502.182-.088.351-.199.503-.331.83-.727.83-1.857 0-2.584ZM12 18a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Z" clip-rule="evenodd"></path></svg>:</strong><br>');
            if(catLaag>0) bodyParts.push('<div style="font-size: 95%;">- Laagseizoen: '+catCoins(catLaag)+'</div>');
            if(catHoog>0) bodyParts.push('<div style="font-size: 95%; margin-top: .2em;">- Hoogseizoen: '+catCoins(catHoog)+'</div>');
            bodyParts.push('</div>');
        }
        bodyParts.push(reserveForm);
        bodyParts.push('</div>');
        bodyParts.push('<div class="col-sm-4 pt-5"><div class="card mt-5 text-center border-radius p-2"><strong style="text-transform: capitalize;">'+esc2(p.name||'')+'</strong><br>');
        if(adres) bodyParts.push('<span>'+esc2(adres)+'</span>'); if(zipCity) bodyParts.push('<span>'+esc2(zipCity)+'</span>'); if(country) bodyParts.push('<span>'+esc2(country)+'</span>');
        bodyParts.push('<br>'); if(phone) bodyParts.push('Tel: '+esc2(phone)+' <br>'); bodyParts.push('<br>'); if(email) bodyParts.push('E-mail: '+esc2(email)); bodyParts.push('<br><br>');
        var websiteUrl=/^https?:\/\//.test(url)?url:url?('https://'+url):''; if(websiteUrl){ bodyParts.push('<a href="'+esc2(websiteUrl)+'" target="_blank" class="btn btn-light befalow border-radius" style="background-color: rgb(0, 139, 211); color: white; font-size: 16pt; font-family: Befalow, sans-serif !important;" rel="noopener noreferrer"> Bekijk website </a>'); }
        bodyParts.push('</div>');
        if(lat!==null && lng!==null && !isNaN(lat) && !isNaN(lng)){
            bodyParts.push('<div class="card text-center border-radius p-2"><br><strong>GPS</strong><small>'+toDMS(lat,true)+' '+toDMS(lng,false)+'</small><small>'+lat.toFixed(4)+', '+lng.toFixed(4)+'</small><br><a href="https://www.google.nl/maps/search/'+lat+','+lng+'" target="_blank" class="btn btn-light befalow border-radius" style="background-color: rgb(0, 139, 211); color: white; font-size: 16pt; font-family: Befalow, sans-serif !important;" rel="noopener noreferrer"> Routebeschrijving </a></div>');
        }
        bodyParts.push('</div></div>');
        bodyParts.push('<div class="container-fluid footer p-5"><div class="container"><div class="row">');
        bodyParts.push('<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Informatie</h3><a href="https://www.svr.nl/veelgestelde-vragen" class="link-dark" target="_blank" rel="noopener noreferrer">Veel gestelde vragen</a> <br><a href="https://www.svr.nl/privacy" class="link-dark" target="_blank" rel="noopener noreferrer">Privacy</a> <br><a href="https://www.svr.nl/algemene-voorwaarden" class="link-dark" target="_blank" rel="noopener noreferrer">Algemene voorwaarden</a> <br><a href="https://svrcamping.de/" class="link-dark" target="_blank" rel="noopener noreferrer">Duitse website</a> <br></div>');
        bodyParts.push('<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Voor campings</h3><a href="https://www.svr.nl/boeren" class="link-dark" target="_blank" rel="noopener noreferrer">Ook SVR camping worden?</a> <br></div>');
        bodyParts.push('<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Contact SVR</h3><a href="tel:0183352741" class="link-dark">0183 352741</a> <br><br><a href="mailto:info@svr.nl" class="link-dark">info@svr.nl</a></div>');
        bodyParts.push('<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Volg ons <a target="_blank" href="https://www.facebook.com/stichtingvrijerecreatie.svr/" style="color: black !important;" rel="noopener noreferrer"><i class="fab fa-facebook" style="font-size: 25pt" aria-hidden="true"></i></a></h3></div>');
        bodyParts.push('</div></div></div></div>');
        return bodyParts.join('');
    }

    function renderDetailIntoFloatReal(objectId){
        var apiBase=window.API_BASE||'https://svr-backend.e60-manuels.workers.dev';
        var detailUrl=apiBase+'/api/objects/'+objectId;
        function onData(data){
          try{
            var obj=(data&&data.object)||{}; var p=obj.properties||{};
            var coords=(obj.geometry&&obj.geometry.coordinates)||[]; var lat=coords.length>1?coords[1]:null; var lng=coords.length>1?coords[0]:null;
            var name=p.name||'Onbekende camping'; var city=p.city||''; var adres=p.adres||''; var zipcode=p.zipcode||''; var country=p.country_full||'';
            var description=String(p.description||p.short_description||'').replace(/<script[\s\S]*?<\/script>/gi,'').replace(/<style[\s\S]*?<\/style>/gi,'').replace(/\r?\n/g,'<br>');
            var images=(Array.isArray(p.images)?p.images:[]).filter(function(u){return typeof u==='string'&&u;}).map(function(u){ return /^https?:\/\//.test(u)?u:apiBase+u; });
            var facList=(Array.isArray(p.facilities)?p.facilities:[]).filter(function(f){return typeof f==='string'&&f;});
            var tariffs=(p.tarieven&&typeof p.tarieven==='object')?p.tarieven:{}; var canReserve=(String(p.reservering)==='1'||p.reservering===true||parseInt(p.reservering)>0);
            var phone=p.tel||''; var email=p.email||''; var url=p.url||''; var zipCity=[zipcode,city].filter(function(s){return String(s).trim();}).map(function(s){return String(s).toUpperCase();}).join(', ');
            if(!ensureEls()) return;
            if(lastTileMeta){ if(lat!==null) lastTileMeta.lat=lat; if(lng!==null) lastTileMeta.lng=lng; lastTileMeta.name=name; lastTileMeta.city=city; try{renderHeader(lastTileMeta);}catch(e){} try{renderFooter(lastTileMeta);}catch(e){} }
            var html=buildBodyHtml(objectId,p,lat,lng,phone,email,url,adres,zipCity,country,description,facList,images,tariffs,canReserve,apiBase);
            scrollEl.innerHTML='<div class="injected-detail-content">'+html+'</div>';
            var swiperEl=scrollEl.querySelector('.svr-detail-swiper');
            if(swiperEl && typeof Swiper!=='undefined' && !swiperEl.dataset.swiperInitialized){
                swiperEl.dataset.swiperInitialized='true';
                try{ new Swiper(swiperEl,{direction:'horizontal',loop:images.length>1,speed:400,roundLengths:true,pagination:{el:'.swiper-pagination',clickable:true},navigation:{nextEl:'.swiper-button-next',prevEl:'.swiper-button-prev'},threshold:10}); }catch(e){}
            }
            if(typeof bootstrap!=='undefined'&&bootstrap.Tooltip){ scrollEl.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(function(el){ try{new bootstrap.Tooltip(el);}catch(e){}}); }
            try{ scrollEl.scrollTop=0; }catch(e){}
          }catch(e){ console.error('onData err', e); }
        }
        try{
        var cached=window._detailCache&&window._detailCache[objectId]; if(cached){onData(cached); return;}
        }catch(e){}
        fetch(detailUrl).then(function(res){ if(!res.ok) throw new Error('HTTP '+res.status); return res.json(); }).then(function(data){ try{ if(window._detailCache) window._detailCache[objectId]=data; }catch(e){} if(currentId===objectId) onData(data); }).catch(function(e){ try{ if(!ensureEls()) return; scrollEl.innerHTML='<div style="padding:16px"><h3 style="color:#c0392b">Fout bij laden</h3><p>'+escDiv(e.message||'')+'</p><button onclick="window.mobileDetailFloat && window.mobileDetailFloat.close()" style="margin-top:12px">Sluiten</button></div>'; }catch(_){}} );
    }

    function closeFloating(opts){
        opts=opts||{}; if(!ensureEls()) return; if(!isOpen){ fullyRestoreTile(); return; }
        closing=true; lastCloseId=currentId; lastCloseAt=Date.now();
        cancelAnim(); dragActive=false; pointerId=null;
        var duration=280; var gen=animGen;
        if(tileCardRef){ try{ tileCardRef.style.visibility=''; }catch(e){} }
        var anim=null;
        try{
            anim=floatEl.animate([
                {transform:'translateY(0px)', opacity:1},
                {transform:'translateY(32px)', opacity:0}
            ],{duration:duration,easing:'cubic-bezier(0.32,0.72,0,1)',fill:'forwards'});
        }catch(e){ anim=null; }
        activeAnim=anim;
        var finishClose=function(){
            if(gen!==animGen) return; activeAnim=null;
            try{ if(anim) anim.cancel(); }catch(e){}
            clearFloatStyles();
            floatEl.classList.remove('is-open'); floatEl.style.visibility='hidden'; floatEl.setAttribute('aria-hidden','true');
            if(scrollEl){ try{scrollEl.scrollTop=0;}catch(e){} scrollEl.innerHTML=''; }
            if(headerEl) headerEl.innerHTML=''; if(footerEl) footerEl.innerHTML='';
            fullyRestoreTile();
            document.body.classList.remove('detail-sheet-open');
            isOpen=false; closing=false;
            try{ var _bd=document.getElementById('svr-filter-backdrop'); if(_bd){ _bd.classList.remove('open'); _bd.style.display='none'; _bd.style.opacity=''; _bd.style.transform=''; } }catch(e){}
            if(window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
            try{
                if(inLandscapeFloat()){
                    var keepScroll = window.__lfKeepColumnScroll;
                    if(keepScroll){ window.__lfKeepColumnScroll = false; }
                    else { var lc=qs('list-container'); if(lc && typeof savedScrollPos==='number') lc.scrollTop=savedScrollPos; }
                }
                else {
                    if(typeof savedScrollPos==='number'){ var l=qs('sheet-list'); if(l){ if(l.scrollWidth>l.clientWidth) l.scrollLeft=savedScrollPos; else l.scrollTop=savedScrollPos; } }
                    if(window.mobileSheet&&window.mobileSheet.restoreState) window.mobileSheet.restoreState(); else if(window.mobileSheet) window.mobileSheet.open('half');
                }
            }catch(e){}
            if(!opts.silentHistory&&history.state&&history.state.view==='detail'){ history.back(); }
            tileRect=null; tileCardRef=null; currentId=null; lastTileMeta=null;
        };
        if(anim && anim.finished){ anim.finished.then(finishClose).catch(finishClose); } else { setTimeout(finishClose,30); }
    }

    function startDrag(e){
        startY=e.clientY; currentDY=0; pointerId=e.pointerId; velSamples=[]; dragActive=false;
        window.addEventListener('pointermove', onPointerMove, {passive:false});
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerUp);
    }
    function onPointerMove(e){
        if(pointerId!==null&&e.pointerId!==pointerId) return;
        var now=performance.now(); velSamples.push([now, e.clientY]); while(velSamples.length&&now-velSamples[0][0]>300) velSamples.shift();
        var dy=e.clientY-startY;
        if(!dragActive){ if(Math.abs(dy)<6) return; if(dy<0) return; }
        if(!dragActive){ dragActive=true; floatEl.classList.add('is-dragging'); try{ floatEl.setPointerCapture(pointerId);}catch(_){} }
        if(e.cancelable) e.preventDefault();
        currentDY=Math.max(0, dy);
        if(!dragFrame){ dragFrame=requestAnimationFrame(function(){ dragFrame=0; floatEl.style.transform='translateY('+currentDY+'px)'; }); }
    }
    function onPointerUp(){
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        var wasDragging=dragActive; dragActive=false; if(dragFrame){ cancelAnimationFrame(dragFrame); dragFrame=0; }
        try{ if(pointerId!==null) floatEl.releasePointerCapture(pointerId);}catch(_){} pointerId=null;
        if(floatEl) floatEl.classList.remove('is-dragging');
        if(!wasDragging) return;
        var threshold=90; var vel=0; if(velSamples.length>=2){ var last=velSamples[velSamples.length-1]; var first=velSamples[0]; var dt=last[0]-first[0]; if(dt>20) vel=(last[1]-first[1])/dt; }
        var shouldClose=currentDY>threshold||(vel>0.6&&currentDY>30);
        if(shouldClose){ closeFloating({silentHistory:false}); }
        else { floatEl.style.transition='transform 260ms cubic-bezier(0.32,0.72,0,1)'; floatEl.style.transform='translateY(0px)'; setTimeout(function(){ if(floatEl){ floatEl.style.transition=''; floatEl.style.transform=''; } },280); }
    }

    function initEvents(){
        if(!ensureEls()) return;
        headerEl.addEventListener('pointerdown', function(ev){
            if(!isOpen) return; if(ev.pointerType==='mouse'&&ev.button!==0) return;
            startDrag(ev);
        }, {passive:false});
        document.addEventListener('keydown', function(ev){ if(ev.key==='Escape'&&isOpen) closeFloating({silentHistory:false}); });
        window.addEventListener('resize', function(){ if(isOpen) computeFull(); });
        document.addEventListener('click', function(ev){
            if(!isOpen||!lastTileMeta) return;
            var t=ev.target.closest&&ev.target.closest('[data-favorite-id]');
            if(t && footerEl && footerEl.contains(t)){
                setTimeout(function(){
                    if(typeof window.isSVRFavorite==='function'){ lastTileMeta.isFav=window.isSVRFavorite(lastTileMeta.id); renderFooter(lastTileMeta); }
                },30);
            }
        });
    }

    window.mobileDetailFloat={open:openFloating, close:function(o){closeFloating(o||{});}, hideImmediate:hideFloatImmediate, isOpen:function(){return isOpen;}, getId:function(){return currentId;}, wasRecentlyClosed:function(id){ return !!(id && lastCloseId===id && (Date.now()-lastCloseAt)<30000); }, computeHalf:computeFull, computeFull:computeFull, computeDetailSize:computeDetailSize};
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', initEvents); else initEvents();
})();

// --- MAP & CORE LOGIC ---







let isListView = false;
let isSearching = false;
logDebug("Map init...");
const map = L.map('map', { zoomControl: false }).setView([52.1326, 5.2913], 8);
function landscapeColPadPx() {
    if (!window.isLandscapeFloat || !window.isLandscapeFloat()) return 0;
    var v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--landscape-col-w')) || 380;
    if (!(v > 0)) return 0;
    return v;
}
function landscapeFitOptions(extra) {
    var o = Object.assign({}, extra || {});
    var pad = landscapeColPadPx();
    if (pad > 0) {
        o.paddingTopLeft = [50, 50];
        o.paddingBottomRight = [pad + 50, 50];
    } else {
        o.padding = [50, 50];
    }
    return o;
}
function landscapePanInside(latlng, opts) {
    var pad = landscapeColPadPx();
    if (pad <= 0) return;
    var o = Object.assign({}, opts || {});
    o.paddingBottomRight = [pad + 12, 12];
    o.paddingTopLeft = [50, 50];
    if (o.animate === undefined) o.animate = true;
    try { map.panInside(latlng, o); } catch (e) {}
}
function landscapeSetView(latlng, zoom, opts) {
    map.setView(latlng, zoom, opts);
    landscapePanInside(latlng, { animate: !!(opts && opts.animate) });
}
const markerCluster = L.markerClusterGroup();
const top10Layer = L.featureGroup();
let centerMarker = null;
let currentUserLatLng = null;
let userLocationMarker = null;
// Android back-bevestiging: tijdstip waarop de 'verlaat de app'-toast getoond
// is. Een tweede back binnen 3 seconden bevestigt het verlaten.
let exitConfirmArmed = 0;

// Add zoom control positioned at bottom right (desktop only)
const isDesktop = isDesktopView();
if (isDesktop) {
    L.control.zoom({
        position: 'bottomright'
    }).addTo(map);
}

const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OSM', crossOrigin: true }).addTo(map);
tiles.on('tileload', () => { if(!window.tilesLogged) { logDebug("Tegels OK"); window.tilesLogged=true; } });
map.addLayer(markerCluster); map.addLayer(top10Layer);

map.on('locationfound', (e) => { 
    if (!currentUserLatLng || currentUserLatLng.distanceTo(e.latlng) > 100) {
        logDebug("Loc: " + e.latlng.lat.toFixed(3) + "," + e.latlng.lng.toFixed(3));
        currentUserLatLng = e.latlng;
    }

    if (window._svrPendingLocateSearch) {
        window._svrPendingLocateSearch = false;
        searchAroundCurrentLocation();
    }

    // Update or create user location marker
    if (userLocationMarker) {
        userLocationMarker.setLatLng(e.latlng);
    } else {
        userLocationMarker = L.marker(e.latlng, {
            icon: L.divIcon({
                className: 'user-location-dot',
                iconSize: [12, 12],
                iconAnchor: [6, 6]
            }),
            zIndexOffset: 1000
        }).addTo(map);
    }
});
map.locate({ watch: false, enableHighAccuracy: true });

function searchAroundCurrentLocation() {
    if (!currentUserLatLng || isSearching) return;
    window._searchIntent = null;
    window._searchCamping = null;
    const input = document.getElementById('searchInput');
    if (input) input.value = '';
    const resetBtn = document.getElementById('searchResetBtn');
    if (resetBtn) resetBtn.style.display = 'none';
    const list = document.getElementById('suggestionsList');
    if (list) list.style.display = 'none';
    window.performSearch(true);
}

$('#locateBtn').on('click', () => {
    if (currentUserLatLng) {
        searchAroundCurrentLocation();
    } else {
        window._svrPendingLocateSearch = true;
        map.locate({ setView: false, enableHighAccuracy: true });
    }
});

function calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371e3; const p1 = lat1 * Math.PI/180, p2 = lat2 * Math.PI/180;
    const dLat = (lat2-lat1) * Math.PI/180, dLon = (lon2-lon1) * Math.PI/180;
    const a = Math.sin(dLat/2)**2 + Math.cos(p1)*Math.cos(p2)*Math.sin(dLon/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// Geometrisch middelpunt (centroid van de bounding box) van een reeks campings
// in API-objectvorm ({ id, geometry: { coordinates: [lng, lat] }, properties }).
// Retourneert null als geen enkele camping een geldige positie heeft.
function centroidOf(campings) {
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity, valid = false;
    for (const c of campings || []) {
        const g = c && c.geometry ? c.geometry.coordinates : null;
        if (!g || g.length < 2) continue;
        const lat = parseFloat(g[1]), lng = parseFloat(g[0]);
        if (!isFinite(lat) || !isFinite(lng)) continue;
        valid = true;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
    }
    if (!valid) return null;
    return { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 };
}

// Verplaatst de rode punaise (zoekcentrum) naar de opgegeven locatie.
// In de favorieten-context (KAART-knop) wordt de punaise onderdrukt: de favoriet
// wordt dan via de marker-popup aangeduid i.p.v. door een rode pin.
function placeSearchMarker(lat, lng) {
    if (centerMarker) map.removeLayer(centerMarker);
    if (window.suppressSearchMarker) return;
    centerMarker = L.marker([lat, lng], {
        icon: L.divIcon({
            className: 'search-marker',
            html: '<i class="fa-solid fa-map-pin" style="color:#c0392b;font-size:30px;"></i>',
            iconSize:[30,30],
            iconAnchor:[15,30]
        }),
        zIndexOffset: 2000
    }).addTo(map);
}

// Geeft dezelfde kaartweergave als een plaatsnaam-zoekopdracht rond (lat,lng):
// het middelpunt uitgebreid met de tien dichtstbijzijnde campings. Zo verwijdt
// een enkele campingmatch uit een naam-zoekopdracht niet maximaal in te zoomen.
function getPlaceSearchViewBounds(lat, lng) {
    const bounds = L.latLngBounds([lat, lng]);
    if (Array.isArray(window.staticCampsites)) {
        window.staticCampsites
            .filter(o => o && o.geometry && o.geometry.coordinates && o.properties && o.properties.type_camping !== 3)
            .map(o => ({ o, d: calculateDistance(lat, lng, o.geometry.coordinates[1], o.geometry.coordinates[0]) }))
            .sort((a, b) => a.d - b.d)
            .slice(0, 10)
            .forEach(({ o }) => { const c = o.geometry.coordinates; bounds.extend([c[1], c[0]]); });
    }
    return bounds;
}

// Geeft de dichtstbijzijnde campings rondom (lat,lng). Gebruikt door de
// favorieten-KAART-knop om de omgeving van een favoriet te tonen (i.p.v. alleen
// de enkele favoriet), zodat de kaart net als op desktop contextmarkers toont.
function nearestCampingsAround(lat, lng, count = 10) {
    if (!Array.isArray(window.staticCampsites)) return [];
    return window.staticCampsites
        .filter(o => o && o.geometry && o.geometry.coordinates)
        .map(c => ({ c, d: calculateDistance(lat, lng, c.geometry.coordinates[1], c.geometry.coordinates[0]) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, count)
        .map(({ c }) => c);
}

function campingCityName(campings) {
    const cities = (campings || [])
        .map(o => o && o.properties ? String(o.properties.city || '').trim() : '')
        .filter(Boolean);
    if (!cities.length) return null;
    return cities.every(c => c.toLowerCase() === cities[0].toLowerCase()) ? cities[0] : null;
}

// Renders lokale campingmatches: filters toepassen, zoekcentrum bepalen,
// lijst + kaart vullen en de punaise op de juiste plaats zetten.
function renderCampingResults(campings, opts) {
    let filtered = campings;

    // Zoekcentrum = middelpunt van de gevonden campings (bij één match de
    // positie van die camping). Dit houdt de rode punaise en de weergegeven
    // afstanden consistent met wat er op de kaart staat.
    const center = centroidOf(filtered);
    const sLat = center ? center.lat : 52.1326;
    const sLng = center ? center.lng : 5.2913;

    const objects = filtered
        .filter(o => o && o.geometry && o.geometry.coordinates)
        .map(o => ({
            ...o,
            distM: calculateDistance(sLat, sLng, o.geometry.coordinates[1], o.geometry.coordinates[0])
        }));

    objects.sort((a, b) => a.distM - b.distM);

    const placeName = (opts && opts.placeName) || (opts && opts.campingName ? campingCityName(filtered) : null);

    if (filtered.length === 1 && opts && opts.campingName) {
        // Enkele match uit een campingnaam-zoekopdracht: net als bij een favoriet
        // op de kaart wordt de camping mét zijn dichtstbijzijnde buren getoond en
        // wordt géén rode punaise geplaatst — de match zelf wordt via de
        // marker-popup aangeduid, met de afstand tot de huidige GPS-locatie
        // (suppressDistance). De recursieve aanroep regelt zelf de kaartweergave.
        const one = filtered[0];
        const oneLat = one.geometry.coordinates[1];
        const oneLng = one.geometry.coordinates[0];
        window.suppressSearchMarker = true;
        window.suppressDistance = true;
        renderCampingResults(nearestCampingsAround(oneLat, oneLng, 10), { placeName: placeName });
        window.suppressDistance = false;
        window.suppressSearchMarker = false;
        // Duidelijk maken welke camping de match is tussen de omringende
        // markers. Op desktop: pan naar de marker en open de popup (zelfde flow
        // als de favorieten-KAART). Op mobiel bestaat er geen popup, dus wordt
        // de marker via selectCampingOnMobile geselecteerd: het sheet gaat naar
        // de tussenstand met de tegel van de match, de marker krijgt de gele pin en
        // de kaart schuift. Anders bleef het sheet op de balk met 10 campings
        // staan zonder te tonen wát de gezochte camping is.
        setTimeout(() => {
            const isDesktop = isDesktopView();
            window.focusOnMarker(oneLat, oneLng, one.id, isDesktop ? 16 : map.getZoom(),
                { mobileSelect: !isDesktop });
        }, 300);
    } else if (filtered.length === 1) {
        // Enkele match uit een andere route (bijv. plaats-zoekopdracht met één
        // resultaat): zoom rond deze camping zoals een plaatsnaam-zoekopdracht,
        // mét de rode punaise op het zoekcentrum en zonder buren te tekenen.
        placeSearchMarker(sLat, sLng);
        window.skipFitBounds = true;
        renderResults(objects, sLat, sLng, { showRelevance: true, placeName: placeName });
        window.skipFitBounds = false;
        const viewBounds = getPlaceSearchViewBounds(sLat, sLng);
        window.lastMapBounds = viewBounds;
        if (!isListView) {
            map.fitBounds(viewBounds, landscapeFitOptions());
        }
    } else {
        placeSearchMarker(sLat, sLng);
        renderResults(objects, sLat, sLng, { showRelevance: true, placeName: placeName });
    }

    window.hasDataOnScreen = true;
    setTimeout(() => map.invalidateSize(), 500);
}

// === FAVORIETEN (lokaal, geen serverafhankelijkheid) ===
const FAVORITES_KEY = 'svrc_favorites';

function getFavoriteIds() {
    try {
        const raw = localStorage.getItem(FAVORITES_KEY);
        return raw ? JSON.parse(raw) : [];
    } catch (e) {
        return [];
    }
}

function saveFavoriteIds(ids) {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(ids));
}

window.isSVRFavorite = function(id) {
    return getFavoriteIds().includes(id);
};

// Toggle voor de hartje-knop in de detailheader. Werkt offline en onafhankelijk
// van de SVR-sessie; favorieten worden lokaal opgeslagen.
window.toggleSVRFavorite = function(id) {
    if (!id) return;
    const favs = getFavoriteIds();
    const isFav = favs.includes(id);
    const next = isFav ? favs.filter(f => f !== id) : favs.concat(id);
    saveFavoriteIds(next);

    // Synchroon houden: hartje in de detailheader én BEWAAR-knoppen op tegels.
    const nextIsFav = !isFav;
    const icon = document.querySelector('#detail-container button[id^="heart_"] i');
    if (icon) {
        icon.classList.toggle('fa-solid', nextIsFav);
        icon.classList.toggle('fa-regular', !nextIsFav);
    }
    document.querySelectorAll('[data-favorite-id]').forEach(btn => {
        if (btn.dataset.favoriteId !== String(id)) return;
        btn.classList.toggle('is-favorite', nextIsFav);
        btn.setAttribute('aria-pressed', String(nextIsFav));
        const tileIcon = btn.querySelector('i');
        if (tileIcon) {
            tileIcon.classList.toggle('fa-solid', nextIsFav);
            tileIcon.classList.toggle('fa-regular', !nextIsFav);
        }
    });
    return nextIsFav;
};

// Toont de favorietenlijst: desktop = right panel overlay, mobile = floating sheet (shared pattern, no backdrop)
window.showFavorites = function(withHistory = true) {
    var isDesktop = isDesktopView();
    if (isDesktop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        const favOverlay = document.getElementById('svr-favorites-overlay');
        const backdrop = document.getElementById('svr-filter-backdrop');
        if (!favOverlay) return;
        renderFavoritesOverlayContent();
        openRightPanel('favorites');
        favOverlay.classList.add('open');
        if (withHistory) {
            var st = history.state;
            if (st && (st.view === 'filters' || st.view === 'favorites')) { history.replaceState({ view: 'favorites' }, ""); }
            else { history.pushState({ view: 'favorites' }, ""); }
        }
        return;
    }
    // Mobile: floating sheet, no backdrop
    renderFavoritesOverlayContent(); // keep desktop container in sync
    var filterEl = document.getElementById('svr-filter-overlay');
    var wasFilterOpen = filterEl && filterEl.classList.contains('open');
    if (wasFilterOpen) { try { filterEl.classList.remove('open'); filterEl.style.transform=''; filterEl.style.transition=''; } catch(e){} }
    // close detail float if open (fav over detail)
    try { if(window.mobileDetailFloat && window.mobileDetailFloat.isOpen()) window.mobileDetailFloat.close({silentHistory:true}); } catch(e){}
    if (window.mobileFavoritesFloat && window.mobileFavoritesFloat.open) {
        window.mobileFavoritesFloat.open();
    } else {
        // fallback to old overlay if new sheet not ready
        const favOverlay = document.getElementById('svr-favorites-overlay');
        if (favOverlay) { favOverlay.style.transform=''; favOverlay.classList.add('open'); }
        var bd=document.getElementById('svr-filter-backdrop'); if(bd){ bd.style.display='block'; bd.classList.add('open'); }
    }
    if (withHistory) {
        var st = history.state;
        if (wasFilterOpen || (st && (st.view === 'filters' || st.view === 'favorites'))) { history.replaceState({ view: 'favorites' }, ""); }
        else { history.pushState({ view: 'favorites' }, ""); }
    }
};

window.hideFavoritesOverlay = function() {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'svr-nav', panel: 'favorites', open: false }, '*');
    }
    var isDesktop = isDesktopView();
    if (isDesktop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        var favOverlay = document.getElementById('svr-favorites-overlay');
        var backdrop = document.getElementById('svr-filter-backdrop');
        if (!favOverlay) { if (backdrop){ backdrop.classList.remove('open'); backdrop.style.display='none'; } if (window.syncSharedBackdrop) window.syncSharedBackdrop(); return; }
        try { favOverlay.style.transition = ''; favOverlay.style.transform = ''; } catch(e){}
        favOverlay.classList.remove('open');
        closeRightPanel();
        favOverlay.style.display = 'none';
        var filtOpen = false;
        try { var fX=document.getElementById('svr-filter-overlay'); filtOpen = fX && fX.classList.contains('open'); } catch(e){}
        if (!filtOpen && backdrop) { backdrop.classList.remove('open'); backdrop.style.display='none'; backdrop.style.opacity=''; backdrop.style.transform=''; }
        if (window.syncSharedBackdrop) window.syncSharedBackdrop();
        return;
    }
    // Mobile: close floating sheet, no backdrop handling needed (favorites is backdrop-less)
    try { if(window.mobileFavoritesFloat) window.mobileFavoritesFloat.hideImmediate(); } catch(e){}
    // also clear legacy overlay if it was used as fallback
    try { var old=document.getElementById('svr-favorites-overlay'); if(old){ old.classList.remove('open'); old.style.transform=''; old.style.transition=''; } } catch(e){}
    try { var bd=document.getElementById('svr-filter-backdrop'); if(bd){ var fe=document.getElementById('svr-filter-overlay'); var fOpen=fe&&fe.classList.contains('open'); if(!fOpen){ bd.classList.remove('open'); bd.style.display='none'; bd.style.opacity=''; bd.style.transform=''; } } } catch(e){}
    if (window.syncSharedBackdrop) try{window.syncSharedBackdrop();}catch(e){}
};

window.closeFavoritesOverlay = function() {
    const isDesktop = isDesktopView();
    if (isDesktop && window.favoriteMapPanned && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        window.favoriteMapPanned = false;
        if (window.lastMapBounds) { map.fitBounds(window.lastMapBounds, landscapeFitOptions()); }
    }
    if (isDesktop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        window.hideFavoritesOverlay();
        const st = history.state;
        if (st && (st.view === 'favorites' || st.view === 'detail')) { history.back(); }
        return;
    }
    // Mobile floating sheet: visual close now, history back after
    try { if(window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen()) { window.mobileFavoritesFloat.close({silentHistory:false}); return; } } catch(e){}
    window.hideFavoritesOverlay();
    const st2 = history.state;
    if (st2 && (st2.view === 'favorites')) { history.back(); }
};

// Opent de detailpagina vanuit de favorietenlijst. De overlay wordt alleen
// visueel gesloten — de favorites history-entry blijft staan, zodat sluiten van
// de detailpagina (history.back) weer op de favorieten uitkomt.
window.openFavoriteDetail = function(id) {
    // On mobile, when opening detail from favorites, replace the favorites history entry with detail
    // so back from detail goes to map, not back to favorites (which caused grey backdrop to reappear after detail swipe).
    // Visual close happens immediately; history entry is replaced.
    if ((!isDesktopView() || (window.isLandscapeFloat && window.isLandscapeFloat())) && history.state && history.state.view === 'favorites') {
        try { history.replaceState({ view: 'detail', objectId: id, source: 'favorites' }, "", "#detail/"+id); } catch(e){}
        window.hideFavoritesOverlay();
        setTimeout(function(){ window.showSVRDetailPage(id, 'list'); }, 80);
        return;
    }
    window.hideFavoritesOverlay();
    const openDetail = () => window.showSVRDetailPage(id, 'list');
    if (isDesktopView() && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        openDetail();
    } else {
        setTimeout(openDetail, 150);
    }
};

// Toont een favoriet op de kaart:
// - Desktop: de favorieten-popup blijft open en de kaart pan/zoomt naar de
//   camping. De lijst/zoekresultaten worden niet vervangen.
// - Mobiel: overlay dicht, kaart naar camping + gele pin, sheet in
//   tegel-stand (peek/half) met precies die tegel actief. Werkt ook als de
//   favoriet niet in de huidige dataset zit (dan /api/objects/{id} fetchen en
//   toevoegen zodat tegel+pin bestaan). Root cause bug: oude code deed
//   renderCampingResults->selectFirst (eerste tegel i.p.v. favoriet) en
//   focusOnMarker zonder mobileSelect, waardoor de sheet terug naar peek
//   klapte en de pin-selectie verloren ging.
window.openFavoriteMap = function(lat, lng, id) {
    const isDesktop = isDesktopView();
    if (isDesktop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        window.favoriteMapPanned = true;
        if (currentUserLatLng) {
            let favMarker = null;
            markerCluster.eachLayer(m => { if (m.objId === id) favMarker = m; });
            if (!favMarker) top10Layer.eachLayer(m => { if (m.objId === id) favMarker = m; });
            if (favMarker) {
                const ll = favMarker.getLatLng();
                const gpsDistKm = (calculateDistance(currentUserLatLng.lat, currentUserLatLng.lng, ll.lat, ll.lng) / 1000).toFixed(1);
                const popup = favMarker.getPopup();
                if (popup) {
                    popup.setContent(popup.getContent().replace(/Afstand: [\d.]+ km/, 'Afstand: ' + gpsDistKm + ' km'));
                }
            }
        }
        window.focusOnMarker(lat, lng, id);
        return;
    }

    function selectFavAfterRender(favId) {
        // Wacht 2 frames zodat rAF chunk klaar is en marker in top10Layer zit
        requestAnimationFrame(function(){
            requestAnimationFrame(function(){
                var marker = null;
                try { markerCluster.eachLayer(function(m){ if(m.objId===favId) marker=m; }); } catch(e){}
                if (!marker) { try { top10Layer.eachLayer(function(m){ if(m.objId===favId) marker=m; }); } catch(e){} }
                if (marker) {
                    if (window.isLandscapeFloat && window.isLandscapeFloat()) {
                        // Landscape: tegel in kolom selecteren + in beeld scrollen, gele pin via selectCampingLandscape
                        try { selectCampingLandscape(marker, marker.camping||null); } catch(e){}
                    } else {
                        var card = document.querySelector('#sheet-list .camping-card[data-camping-id="'+favId+'"]');
                        if (card && window.mobileSheet) {
                            try { window.mobileSheet.fitHalfToCard && window.mobileSheet.fitHalfToCard(card); } catch(e){}
                            window.mobileSheet.open('half');
                            setTimeout(function(){
                                try { window.mobileSheet.alignCardToTop && window.mobileSheet.alignCardToTop(card); } catch(e){}
                            }, 200);
                        } else if (window.mobileSheet) {
                            window.mobileSheet.open('half');
                        }
                        // Geel pinnen + kaart boven sheet houden
                        try {
                            var sc = window.setSelectedCamping || null;
                            if (typeof sc === 'function') { sc(marker); }
                            else if (typeof selectCampingOnMobile === 'function') { selectCampingOnMobile(marker, marker.camping||null); }
                        } catch(e){}
                        try {
                            var half = 0;
                            try { var rv=getComputedStyle(document.documentElement).getPropertyValue('--sheet-half'); half=parseFloat(rv)||176; } catch(_){}
                            map.panInside(marker.getLatLng(), { paddingBottomRight:[0, half+24], animate:true });
                        } catch(e){}
                    }
                } else {
                    if (window.mobileSheet) window.mobileSheet.open('half');
                }
            });
        });
    }

    function renderAroundCamping(campingObj) {
        var clat = campingObj.geometry ? campingObj.geometry.coordinates[1] : lat;
        var clng = campingObj.geometry ? campingObj.geometry.coordinates[0] : lng;
        var favId = campingObj.id;
        window.suppressDistance = true;
        window.suppressSearchMarker = true;
        try {
            // Direct renderResults zodat favOverride zeker meekomt (skip de
            // tussenlaag renderCampingResults die sorts/relevance doet en fav kwijt
            // kan raken bij 1-match paden). Zet favoriet zelf op eerste plek.
            var nearby = nearestCampingsAround(clat, clng, 10);
            var hasFav = nearby.some(function(x){ return x && x.id===favId; });
            if (!hasFav) nearby.unshift(campingObj);
            else {
                // Breng favoriet naar index 0 zodat hij eerste tegel is en marker in top10Layer
                nearby = [campingObj].concat(nearby.filter(function(x){ return x && x.id!==favId; }));
            }
            // Bereken distM en bounds rond fav
            var objs = nearby.filter(function(o){ return o && o.geometry && o.geometry.coordinates; }).map(function(o){
                return Object.assign({}, o, { distM: calculateDistance(clat, clng, o.geometry.coordinates[1], o.geometry.coordinates[0]) });
            });
            objs.sort(function(a,b){ return a.distM-b.distM; });
            // Zet favoriet toch weer vooraan ongeacht afstand (0m vs bijv 12m kan door sort wijzigen)
            var favObj = objs.find(function(x){ return x.id===favId; });
            if (favObj) { objs = [favObj].concat(objs.filter(function(x){ return x.id!==favId; })); }
            renderResults(objs, clat, clng, { favSelectId: favId });
        } catch(e){
            try { window.focusOnMarker(clat, clng, favId, 16, {mobileSelect:true}); } catch(_){}
        }
        window.suppressSearchMarker = false;
        window.suppressDistance = false;
        selectFavAfterRender(favId);
    }

    window.hideFavoritesOverlay();
    setTimeout(function(){
        var all = window.staticCampsites || [];
        var found = null;
        for (var i=0;i<all.length;i++){ if(all[i]&&all[i].id===id){ found=all[i]; break; } }
        if (found) {
            renderAroundCamping(found);
        } else {
            // Niet in huidige dataset: haal detail op, maak map-object
            var apiBase = window.API_BASE || 'https://svr-backend.e60-manuels.workers.dev';
            fetch(apiBase + '/api/objects/' + id).then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); }).then(function(data){
                var obj = data && data.object ? data.object : null;
                if (!obj || !obj.geometry || !obj.geometry.coordinates) throw new Error('no geometry');
                // Zet in staticCampsites zodat build/lookup werkt
                try {
                    var exists = (window.staticCampsites||[]).some(function(x){ return x&&x.id===obj.id; });
                    if (!exists) { window.staticCampsites = (window.staticCampsites||[]).concat([obj]); }
                } catch(e){}
                // Als lat/lng params ontbraken, gebruik fetched coords
                if (!lat || !lng) {
                    lat = obj.geometry.coordinates[1];
                    lng = obj.geometry.coordinates[0];
                }
                renderAroundCamping(obj);
            }).catch(function(){
                // Fallback: alleen die ene camping op de kaart zetten
                if (lat && lng) {
                    var fake = { id:id, geometry:{coordinates:[lng,lat]}, properties:{name:'Favoriet', city:'', type_camping:0}, distM:0 };
                    try { window.staticCampsites = (window.staticCampsites||[]).concat([fake]); } catch(e){}
                    window.suppressDistance=true; window.suppressSearchMarker=true;
                    try {
                        var fbObjs = [fake].concat(nearestCampingsAround(lat,lng,9)).filter(function(o){ return o && o.geometry && o.geometry.coordinates; }).map(function(o){ return Object.assign({}, o, { distM: calculateDistance(lat,lng,o.geometry.coordinates[1],o.geometry.coordinates[0]) }); });
                        var favFake = fbObjs.find(function(x){ return x.id===id; });
                        if (favFake) fbObjs = [favFake].concat(fbObjs.filter(function(x){ return x.id!==id; }));
                        renderResults(fbObjs, lat, lng, { favSelectId: id });
                    } catch(e2) { try { window.focusOnMarker(lat,lng,id,16,{mobileSelect:true}); } catch(_){} }
                    window.suppressSearchMarker=false; window.suppressDistance=false;
                    selectFavAfterRender(id);
                }
            });
        }
        if (history.state && history.state.view === 'favorites') {
            history.pushState({ view: 'map', fromFavorites: true }, '');
        }
    }, 150);
};

// Leegt de favorietenlijst via de "Wis favorieten"-knop en hertekent de overlay
// (toont dan de lege-staatmelding). Zelfde gedrag als "Wis filters". Ook tilesync: was bug dat hartje solid rood bleef.
window.clearFavorites = function() {
    saveFavoriteIds([]);
    // Sync all tile FAVORIET buttons to unfav state (fixes "recreatie en vakantieverblijf meck" still solid red)
    try{
        document.querySelectorAll('[data-favorite-id]').forEach(function(btn){
            btn.classList.remove('is-favorite');
            btn.setAttribute('aria-pressed','false');
            var ic=btn.querySelector('i');
            if(ic){ ic.classList.remove('fa-solid'); ic.classList.add('fa-regular'); }
        });
        var detailHeart=document.querySelector('#detail-container button[id^="heart_"] i, #mobile-detail-sheet-footer [data-favorite-id] i');
        if(detailHeart){ detailHeart.classList.remove('fa-solid'); detailHeart.classList.add('fa-regular'); }
    }catch(e){}
    renderFavoritesOverlayContent();
    try{ if(window.mobileFavoritesFloat && window.mobileFavoritesFloat.open) window.mobileFavoritesFloat.open(); }catch(e){}
};

// Vult de favorieten-overlay met dezelfde campingkaarten als de lijstweergave.
// Onderhoudt zowel #favorites-container (desktop) als #mobile-fav-list (mobile float).
function renderFavoritesOverlayContent() {
    const container = document.getElementById('favorites-container');
    const mobileScroll = document.getElementById('mobile-favorites-scroll');
    const favs = getFavoriteIds();
    const campings = (window.staticCampsites || []).filter(c => favs.includes(c.id));

    var desktopHtml='';
    if (campings.length === 0) {
        desktopHtml = '<div style="padding:20px;text-align:center;">Nog geen favorieten. Tik op het hartje <i class="fa-regular fa-heart" style="color:#c0392b;"></i> "Favoriet" in een camping om favoriet te maken.</div>';
    } else {
        desktopHtml = campings.map(c => {
            const g = c.geometry ? c.geometry.coordinates : null;
            const lat = g ? g[1] : null;
            const lng = g ? g[0] : null;
            const name = c.properties ? (c.properties.name || 'Onbekende camping') : 'Onbekende camping';
            const city = c.properties ? (c.properties.city || '') : '';
            const safeName = btoa(unescape(encodeURIComponent(name)));
            const favThumbUrl = thumbUrlFromFirstImage(c.properties ? (c.properties.first_image || (Array.isArray(c.properties.images) ? c.properties.images[0] : '')) : '');
            const favThumbHtml = favThumbUrl
                ? `<span class="card-thumb"><img src="${favThumbUrl}" alt="" loading="lazy" decoding="async" onerror="this.closest('.card-thumb').remove()"></span>`
                : '';
            return `<div class="camping-card" data-camping-id="${c.id}">
                <div class="card-body${favThumbUrl ? ' has-thumb' : ''}">
                    ${favThumbHtml}
                    <h3 class="camping-name-link" onclick="window.openFavoriteDetail('${c.id}'); return false;">${name}</h3>
                    <div class="card-location"><i class="fa-solid fa-map-pin"></i> ${city}</div>
                </div>
                <div class="camping-actions">
                    <a href="#" class="action-btn btn-kaart" onclick="window.openFavoriteMap(${lat},${lng}, '${c.id}'); return false;"><i class="fa-solid fa-map"></i> KAART</a>
                    <a href="#" class="action-btn btn-route" onclick="window.openNavHelper(${lat}, ${lng}, '${safeName}'); return false;"><i class="fa-solid fa-route"></i> ROUTE</a>
                    <a href="#" class="action-btn btn-info" onclick="window.openFavoriteDetail('${c.id}'); return false;"><i class="fa-solid fa-circle-info"></i> INFO</a>
                </div>
            </div>`;
        }).join('');
    }
    if (container) container.innerHTML = desktopHtml;
    // Mobile floating sheet list – if open, fully re-render via its own helper to keep yellow tile style
    try{
        var mList=document.getElementById('mobile-fav-list');
        if (mList && mobileScroll) {
            if (campings.length===0) {
                mList.outerHTML='';
                mobileScroll.innerHTML='<div class="fav-empty">Nog geen favorieten. Tik op het hartje <i class="fa-regular fa-heart" style="color:#c0392b;"></i> "Favoriet" in een camping om favoriet te maken.</div>';
            } else {
                // trigger float re-render
                if(window.mobileFavoritesFloat && window.mobileFavoritesFloat.open) window.mobileFavoritesFloat.open();
            }
        } else if (mobileScroll) {
            // if no existing list, ensure empty message unified
            var hasList = mobileScroll.querySelector('#mobile-fav-list');
            if (!hasList && campings.length===0 && (window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen && window.mobileFavoritesFloat.isOpen())) {
                mobileScroll.innerHTML='<div class="fav-empty">Nog geen favorieten. Tik op het hartje <i class="fa-regular fa-heart" style="color:#c0392b;"></i> "Favoriet" in een camping om favoriet te maken.</div>';
            }
        }
    }catch(e){}
}

function applyState(state) {
    if (!state) return;
    
    const isDesktop = isDesktopView();

    // Only hide detail container if the new state is NOT a detail view
    // This prevents the hide/show flash when updating detail content
    if (state.view !== 'detail') {
        if ($('#detail-container').hasClass('open') && window.parent !== window) {
            window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: false }, '*');
        }
        $('#detail-container').hide().removeClass('open');
    }

    // On desktop, don't hide containers - let CSS handle visibility via body classes
    if (!isDesktop) {
        // Mobiel: de kaart blijft ALTIJD zichtbaar. De lijst zit in het
        // bottom sheet, dus #list-container wordt hier niet meer getoond.
        $('#map-container').show();
        $('#list-container').hide();

        // Reset button visibility
        $('#locateBtn').hide();

        if (window.mobileSheet) {
            if (state.view === 'list') {
                window.mobileSheet.open('peek');
            } else {
                // 'map', 'detail' of onbekend: sheet dicht, kaart volledig zichtbaar
                window.mobileSheet.collapse();
            }
        }
    }

    switch (state.view) {
        case 'list':
            isListView = true;
            if (!isDesktop) {
                setTimeout(() => { if (map) map.invalidateSize(); }, 100);
            }
            if (isDesktop) {
                $('#toggleView').hide().removeClass('visible');
            }
            break;
        case 'map':
            isListView = false;
            if (!isDesktop) {
                $('#map-container').show();
                setTimeout(() => {
                    map.invalidateSize();
                    if (window.lastMapBounds) {
                        map.fitBounds(window.lastMapBounds, landscapeFitOptions());
                    }
                }, 100);
            }
            // Desktop: hide toggle button (will show on scroll)
            if (isDesktop) {
                $('#toggleView').hide().removeClass('visible');
            }
            // Locate button: show on map view (both mobile and desktop)
            $('#locateBtn').show();
            break;
        case 'detail':
            isListView = false;
            if (!isDesktop) {
                if (window.mobileSheet) window.mobileSheet.collapse();
            }
            break;
        default:
            isListView = false;
            if (!isDesktop) {
                $('#map-container').show();
                if (window.mobileSheet) window.mobileSheet.collapse();
                setTimeout(() => map.invalidateSize(), 100);
            }
            // Desktop: hide toggle button (will show on scroll)
            if (isDesktop) {
                $('#toggleView').hide().removeClass('visible');
            }
            // Locate button: op desktop altijd zichtbaar; op mobiel zit hij
            // altijd in de actieknoppenstack (zichtbaarheid via applySnap).
            if (isDesktop) $('#locateBtn').show();
            break;
    }
}

// --- SCROLL TO TOP LOGIC ---
// Desktop: hide/show toggle (#toggleView) op scroll in de lijst.
$('#list-container').on('scroll', function() {
    if (!isDesktopView()) return;
    if ($(this).scrollTop() > 300) {
        $('#toggleView').addClass('visible').show();
        $('#toggleView i').attr('class', 'fas fa-chevron-up');
    } else {
        $('#toggleView').removeClass('visible').hide();
    }
});

// Function to handle showing the detail page with context-aware positioning
// source: 'map' (clicked from map marker) or 'list' (clicked from list card) or 'auto' (detect)
window.showSVRDetailPage = function(objectId, source = 'auto') {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: true }, '*');
    }
    const detailOverlay = document.getElementById('detail-container');
    const detailSheet = detailOverlay.querySelector('.detail-sheet-content');
    const splashScreen = document.getElementById('detail-splash');
    const backdrop = document.getElementById('svr-filter-backdrop');
    const isDesktop = isDesktopView();

    // Sluit een geopende filter-overlay zodat de detailpagina zichtbaar wordt
    const filterOverlayEl = document.getElementById('svr-filter-overlay');
    const filterBackdropEl = document.getElementById('svr-filter-backdrop');
    const filtersWereOpen = !!(filterOverlayEl && filterOverlayEl.classList.contains('open'));
    if (filtersWereOpen) {
        filterOverlayEl.classList.remove('open');
        filterOverlayEl.style.display = 'none';
        filterOverlayEl.style.transform = '';
        if (filterBackdropEl) {
            filterBackdropEl.classList.remove('open');
            filterBackdropEl.style.display = 'none';
        }
        if (window.parent !== window) {
            window.parent.postMessage({ type: 'svr-nav', panel: 'filter', open: false }, '*');
        }
    }

    // If a detail page is already open, replace it (prevent stacking)
    const wasDetailOpen = history.state && history.state.view === 'detail';
    
    if (wasDetailOpen) {
        // Clear existing content without animation
        const elementsToClear = Array.from(detailSheet.children);
        elementsToClear.forEach(el => {
            if (el.id !== 'detail-splash') el.remove();
        });
        // Replace the current history state instead of pushing a new one
        history.replaceState({ view: 'detail', objectId: objectId, source: source }, "", `#detail/${objectId}`);
    }

    // Determine source context
    if (source === 'auto') {
        if (isDesktop) {
            // On desktop, detect based on current mode
            if (document.body.classList.contains('list-only-mode')) {
                source = 'list';
            } else if (document.body.classList.contains('map-only-mode')) {
                source = 'map';
            } else {
                // Split mode - default to opening in map panel (right side)
                source = 'map'; // Clicked from map, open in list panel area
            }
        } else {
            source = isListView ? 'list' : 'map';
        }
    }

    // Desktop: Open as panel, Mobile: Open as fullscreen overlay
    if (isDesktop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        // Verwijder eventuele oude context-klassen (niet meer nodig maar veilig)
        detailOverlay.classList.remove('detail-from-map', 'detail-from-list');

        // Splash verbergen op desktop (CSS doet dit al, maar voor zekerheid)
        if (splashScreen) splashScreen.style.display = 'none';

        // Verwijder bestaande inhoud (behalve splash)
        const elementsToClear = Array.from(detailSheet.children);
        elementsToClear.forEach(el => {
            if (el.id !== 'detail-splash') el.remove();
        });

        // Open het rechter paneel
        openRightPanel('detail');

        // Synchroniseer kaart op desktop als we vanuit de lijst komen
        if (source === 'list' && window.staticCampsites) {
            const camping = window.staticCampsites.find(c => c.id === objectId);
            if (camping && window.focusOnMarker) {
                const cLat = camping.geometry && camping.geometry.coordinates ? camping.geometry.coordinates[1] : (camping.lat !== undefined ? camping.lat : null);
                const cLng = camping.geometry && camping.geometry.coordinates ? camping.geometry.coordinates[0] : (camping.lng !== undefined ? camping.lng : null);
                if (cLat !== null && cLng !== null) {
                    // Focus op marker met HUIDIGE zoomniveau
                    window.focusOnMarker(cLat, cLng, objectId, map.getZoom());
                }
            }
        }

        // Push state voor backknop-ondersteuning (only if not replacing)
        if (wasDetailOpen || filtersWereOpen) {
            history.replaceState({ view: 'detail', objectId: objectId, source: source }, "", `#detail/${objectId}`);
        } else {
            history.pushState({ view: 'detail', objectId: objectId, source: source }, "", `#detail/${objectId}`);
        }
        renderDetail(objectId);
        return; // Vroeg terugkeren, rest van de functie is mobile-only
    }

    // Mobile: use floating bottom-sheet growing from tile (Phase1 container transform)
    if (!isDesktop || (window.isLandscapeFloat && window.isLandscapeFloat())) {
        if (window.mobileDetailFloat) {
            if (window.mobileSheet) { window.mobileSheet.rememberState(); }
            if (wasDetailOpen || filtersWereOpen) {
                history.replaceState({ view: 'detail', objectId: objectId, source: source }, "", `#detail/${objectId}`);
            } else {
                history.pushState({ view: 'detail', objectId: objectId, source: source }, "", `#detail/${objectId}`);
            }
            var opened = window.mobileDetailFloat.open(objectId);
            if (opened) return;
        }
        // Fallback to old fullscreen if floating not available
        if (window.mobileSheet) {
            window.mobileSheet.rememberState();
            window.mobileSheet.collapse({ keepSelection: true });
        }
    }

    // CRITICAL FIX: Explicitly remove transform property and force reflow
    detailSheet.style.removeProperty('transform');
    detailSheet.style.transition = 'none';
    void detailSheet.offsetWidth;
    detailSheet.style.transition = '';

    // Clear actual content area
    if (!isDesktop) {
        const elementsToClear = Array.from(detailSheet.children).filter(el => el.id !== 'detail-splash');
        elementsToClear.forEach(el => el.remove());
    } else {
        const elementsToClear = Array.from(detailSheet.children);
        elementsToClear.forEach(el => el.remove());
    }

    if (backdrop && !isDesktop) {
        backdrop.style.display = 'block';
        setTimeout(() => backdrop.classList.add('open'), 10);
    }

    detailOverlay.style.display = 'block';
    if (!isDesktop) { setTimeout(() => { detailOverlay.classList.add('open'); }, 10); }

    if (wasDetailOpen || filtersWereOpen) {
        history.replaceState({ view: 'detail', objectId: objectId, source: source }, "", `#detail/${objectId}`);
    } else {
        history.pushState({ view: 'detail', objectId: objectId, source: source }, "", `#detail/${objectId}`);
    }
    renderDetail(objectId);
};

// Function to handle the back action for the detail sheet
window.handleDetailBack = function() {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: false }, '*');
    }
    const detailOverlay = document.getElementById('detail-container');
    const detailSheet = detailOverlay.querySelector('.detail-sheet-content');
    const backdrop = document.getElementById('svr-filter-backdrop');
    const splashScreen = document.getElementById('detail-splash');
    const isDesktop = isDesktopView();

    // Remove desktop panel context classes
    detailOverlay.classList.remove('detail-from-map', 'detail-from-list');

    if (isDesktop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
        closeRightPanel();
        detailOverlay.classList.remove('detail-from-map', 'detail-from-list');
        detailOverlay.style.display = 'none';
        if (splashScreen) splashScreen.style.display = 'none';
        if (history.state && history.state.view === 'detail') { history.back(); }
        return;
    }
    // Mobile: if floating sheet is open, close via floating (reverse anim, restores tile)
    if (window.mobileDetailFloat && window.mobileDetailFloat.isOpen()) {
        window.mobileDetailFloat.close({ silentHistory: false });
        return;
    }
    // Fallback fullscreen mobile
    detailSheet.classList.remove('open');
    detailOverlay.classList.remove('open');
    if (backdrop) backdrop.classList.remove('open');
    if (splashScreen) splashScreen.classList.add('hide');
    setTimeout(() => {
        detailOverlay.style.display = 'none';
        if (backdrop && !document.getElementById('svr-filter-overlay').classList.contains('open')) { backdrop.style.display = 'none'; }
        if (splashScreen) { splashScreen.classList.remove('hide'); }
    }, 400);
    if (history.state && history.state.view === 'detail') { history.back(); }
};


// Toont een tijdelijke toast-melding (wordt na ~2.8s automatisch verwijderd).
function showAppExitToast() {
    let toast = document.getElementById('app-exit-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'app-exit-toast';
        toast.className = 'app-exit-toast';
        document.body.appendChild(toast);
    }
    toast.textContent = 'Nogmaals terug-drukken om de app te verlaten';
    toast.classList.add('visible');
    clearTimeout(showAppExitToast._timer);
    showAppExitToast._timer = setTimeout(() => {
        toast.classList.remove('visible');
    }, 2800);
}


// Update onpopstate to handle the sheet animation on history changes
window.onpopstate = (e) => {
    const detailOverlay = document.getElementById('detail-container');
    const detailSheet = detailOverlay.querySelector('.detail-sheet-content');
    const backdrop = document.getElementById('svr-filter-backdrop');
    const splashScreen = document.getElementById('detail-splash');
    const filterOverlay = document.getElementById('svr-filter-overlay');

    // ---- Mobiel: detail/fav floating sluiten eerst (back = reverse anim) ----
    if ((!isDesktopView() || (window.isLandscapeFloat && window.isLandscapeFloat())) && window.mobileDetailFloat && window.mobileDetailFloat.isOpen()) {
        var destIsDetail = e.state && e.state.view === 'detail';
        if (destIsDetail) { return; }
        window.mobileDetailFloat.close({ silentHistory: true });
        // Fall through to restore sheet state below (list/map branch)
    }
    if ((!isDesktopView() || (window.isLandscapeFloat && window.isLandscapeFloat())) && window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen()) {
        var destIsFav = e.state && e.state.view === 'favorites';
        if (destIsFav) { return; }
        window.mobileFavoritesFloat.close({ silentHistory: true });
    }
    if ((!isDesktopView() || (window.isLandscapeFloat && window.isLandscapeFloat())) && window.mobileFilterFloat && window.mobileFilterFloat.isOpen && window.mobileFilterFloat.isOpen()) {
        var destIsFilter = e.state && e.state.view === 'filters';
        if (destIsFilter) { return; }
        window.mobileFilterFloat.close({ silentHistory: true });
    }

    // ---- Mobiel: eerste back drukt het sheet terug op de balk ----

    // Alleen als er geen detail/filter/favorieten open is. Zo raakt een
    // gebruiker bij het sluiten van het sheet nooit onbedoeld de app uit.
    // Niet helemaal dichtklappen: de balk toont het aantal campings en moet
    // zichtbaar blijven, net als na het omlaag vegen.
    // Bij een statisch sheet kan de gebruiker niets inklappen: deze tak
    // overslaan zodat de back-druk naar de exit-bevestiging/historie gaat.
    if (!isDesktopView() && window.mobileSheet && window.mobileSheet.isOpen() &&
        !(window.mobileSheet.isStatic && window.mobileSheet.isStatic())) {
        const v = e.state && e.state.view;
        // Naast de doel-state telt ook een paneel dat nú openstaat: het sheet
        // heeft geen verborgen stand meer (isOpen is op mobiel altijd waar),
        // dus de detail-overlay bepaalt hier of het een sheet-back is of een
        // paneel-back die de restoreState hieronder moet afhandelen.
        const favOverlayEarly = document.getElementById('svr-favorites-overlay');
        const panelOpen = (v === 'detail' || v === 'filters' || v === 'favorites') ||
            (detailOverlay && detailOverlay.classList.contains('open')) ||
            (filterOverlay && filterOverlay.classList.contains('open')) ||
            (favOverlayEarly && favOverlayEarly.classList.contains('open')) ||
            (window.mobileDetailFloat && window.mobileDetailFloat.isOpen && window.mobileDetailFloat.isOpen()) ||
            (window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen && window.mobileFavoritesFloat.isOpen()) ||
            (window.mobileFilterFloat && window.mobileFilterFloat.isOpen && window.mobileFilterFloat.isOpen());
        if (!panelOpen) {
            window.mobileSheet.open('peek');
            isListView = false;
            // Ook de eventueel nog openstaande overlays moeten hier sluiten.
            // Verderop in deze functie gebeurt dat ook, maar daar komen we
            // niet meer door dit vroege return. Zonder deze regels bleef het
            // filterpaneel open na 'Toepassen' en moest de gebruiker een
            // tweede keer tikken (de history-entry is dan al verbruikt, en
            // closeFilterOverlay valt dan terug op hideFilterOverlay).
            const openFilterEl = document.getElementById('svr-filter-overlay');
            if (openFilterEl && openFilterEl.classList.contains('open')) {
                window.hideFilterOverlay();
            }
            const openFavEl = document.getElementById('svr-favorites-overlay');
            if (openFavEl && openFavEl.classList.contains('open')) {
                window.hideFavoritesOverlay();
            }
            // De state waar we nu op staan blijft geldig; niets terugpushen.
            return;
        }
    }

    // ---- Android back-exit bevestiging (alleen mobiel + niet-geïnstalleerd) ----
    // Een 'laatste' back-press (binnen de app niets meer om terug te keren,
    // gemarkeerd via de __svrBase-entry) verlaat de app NIET meteen, maar toont
    // eerst een toast. Een tweede back binnen 3s bevestigt het verlaten.
    if (e.state && e.state.__svrBase === true && !isDesktopView()) {
        const installed = typeof window.isAppInstalled === 'function' && window.isAppInstalled();
        if (!installed) {
            const now = Date.now();
            if (exitConfirmArmed && (now - exitConfirmArmed) < 3000) {
                // Bevestigd: naar de entry vóór de basis-entry navigeren = app verlaten
                exitConfirmArmed = 0;
                history.back();
                return;
            }
            exitConfirmArmed = now;
            showAppExitToast();
            // Guard opnieuw pushen zodat een volgende back wéér deze branch raakt
            history.pushState({ view: 'map' }, "", window.location.pathname);
            setTimeout(() => { exitConfirmArmed = 0; }, 3000);
            return;
        }
    }
    // ---- Einde Android back-exit bevestiging ----

    if (e.state) {
        const isDesktopPop = isDesktopView();
        if (isDesktopPop && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
            // Op desktop: herstel body-class en sluit panelen indien nodig
            if (!e.state || (e.state.view !== 'detail' && e.state.view !== 'filters' && e.state.view !== 'favorites')) {
                closeRightPanel();
            }
            if (e.state && e.state.view === 'detail' && e.state.objectId) {
                // Detail heropenen via history (bijv. forward-navigatie)
                openRightPanel('detail');
                renderDetail(e.state.objectId);
            }
            if (e.state && e.state.view === 'favorites') {
                // Favorieten heropenen via history (bijv. forward-navigatie)
                window.showFavorites(false);
            }
            if (!e.state || e.state.view === 'map' || e.state.view === 'list' || e.state.view === 'split') {
                // Standaard desktop: niets te doen, kaart en lijst zijn altijd zichtbaar
                if (map) setTimeout(() => map.invalidateSize(), 100);
            }
            return; // Desktop afgehandeld, mobile-logica overslaan
        }

        applyState(e.state);
        
        // Handle Filters View
        if (e.state.view === 'filters') {
            if (window.parent !== window) {
                window.parent.postMessage({ type: 'svr-nav', panel: 'filter', open: true }, '*');
            }
            // Close favorites floating + old overlay if present
            try{ if(window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen()) window.mobileFavoritesFloat.close({silentHistory:true}); }catch(e){}
            var existingFav = document.getElementById('svr-favorites-overlay');
            if (existingFav && existingFav.classList.contains('open')) {
                try { existingFav.classList.remove('open'); existingFav.style.transform=''; existingFav.style.transition=''; } catch(e){}
            }
            if (window.mobileFilterFloat && window.mobileFilterFloat.open) {
                window.mobileFilterFloat.open();
            } else {
                backdrop.style.display = 'block';
                filterOverlay.classList.add('open');
                backdrop.classList.add('open');
            }
        } else {
            if (filterOverlay && filterOverlay.classList.contains('open')) {
                window.hideFilterOverlay();
            } else if ((!isDesktopView() || (window.isLandscapeFloat && window.isLandscapeFloat())) && window.mobileFilterFloat && window.mobileFilterFloat.isOpen && window.mobileFilterFloat.isOpen()) {
                window.mobileFilterFloat.close({ silentHistory: true });
            }
        }

        // Handle Favorites View (mobile float + desktop overlay)
        const favOverlayPop = document.getElementById('svr-favorites-overlay');
        if (e.state.view === 'favorites') {
            if (window._closingFilter) {
                window._closingFilter = false;
                try { if(favOverlayPop){ favOverlayPop.classList.remove('open'); favOverlayPop.style.transform=''; favOverlayPop.style.transition=''; } } catch(e){}
                try{ if(window.mobileFavoritesFloat) window.mobileFavoritesFloat.hideImmediate(); }catch(e){}
                if (backdrop) { backdrop.classList.remove('open'); backdrop.style.display='none'; backdrop.style.opacity=''; backdrop.style.transform=''; }
                if (window.syncSharedBackdrop) window.syncSharedBackdrop();
                setTimeout(function(){ try { history.back(); } catch(e){} }, 20);
            } else {
                if (window.parent !== window) {
                    window.parent.postMessage({ type: 'svr-nav', panel: 'favorites', open: true }, '*');
                }
                if (filterOverlay && filterOverlay.classList.contains('open')) {
                    try { filterOverlay.classList.remove('open'); filterOverlay.style.transform=''; filterOverlay.style.transition=''; } catch(e){}
                }
                // backdrop-less for favorites float – only show backdrop for filter overlay path
                if (isDesktopView() && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
                    backdrop.style.display = 'block';
                    favOverlayPop.classList.add('open');
                    backdrop.classList.add('open');
                } else {
                    // mobile floating sheet
                    try { var _bd=document.getElementById('svr-filter-backdrop'); if(_bd){ var feTmp=document.getElementById('svr-filter-overlay'); if(!(feTmp&&feTmp.classList.contains('open'))){ _bd.classList.remove('open'); _bd.style.display='none'; _bd.style.opacity=''; _bd.style.transform=''; } } }catch(e){}
                    if (window.mobileFavoritesFloat && window.mobileFavoritesFloat.open) window.mobileFavoritesFloat.open();
                    else { backdrop.style.display = 'block'; favOverlayPop.classList.add('open'); backdrop.classList.add('open'); }
                }
            }
        } else {
            // For any other view, if favorites were open, hide them (both old and new)
            if (favOverlayPop && favOverlayPop.classList.contains('open')) {
                window.hideFavoritesOverlay();
            }
            try{ if(window.mobileFavoritesFloat && window.mobileFavoritesFloat.isOpen()) window.mobileFavoritesFloat.hideImmediate(); }catch(e){}
        }

        // Handle Detail View
        if (e.state.view === 'detail' && e.state.objectId) {
            // Mobiel: opening via floating sheet gebruiken; de oude fullscreen
            // detail mag hier nooit meer openen. Een verlate popstate naar deze
            // net-gesloten camping wordt overgeslagen (entry -> map) zodat het
            // sheet gesloten blijft.
            if (window.mobileDetailFloat && window.mobileDetailFloat.wasRecentlyClosed && window.mobileDetailFloat.wasRecentlyClosed(e.state.objectId)) {
                try { history.replaceState({ view: 'map' }, "", window.location.pathname + window.location.search); } catch(e) {}
                if (splashScreen) splashScreen.classList.add('hide');
                detailSheet.classList.remove('open');
                detailOverlay.classList.remove('open');
                if (window.syncSharedBackdrop) window.syncSharedBackdrop();
                if (window.mobileSheet) window.mobileSheet.restoreState();
                return;
            }
            if (isDesktopView() && !(window.isLandscapeFloat && window.isLandscapeFloat())) {
                if (window.parent !== window) {
                    window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: true }, '*');
                }
                if (splashScreen) {
                    splashScreen.classList.remove('hide');
                    typewriterEffect('detail-splash-text', 'Kamperen bij de boer');
                    const elementsToClear = Array.from(detailSheet.children).filter(el => el.id !== 'detail-splash');
                    elementsToClear.forEach(el => el.remove());
                }
                if (backdrop) {
                    backdrop.style.display = 'block';
                    setTimeout(() => backdrop.classList.add('open'), 10);
                }
                detailOverlay.style.display = 'block';
                setTimeout(() => {
                    detailOverlay.classList.add('open');
                    detailSheet.classList.add('open');
                    renderDetail(e.state.objectId);
                }, 10);
            } else if (window.mobileDetailFloat && window.mobileDetailFloat.open) {
                if (window.parent !== window) {
                    window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: true }, '*');
                }
                if (splashScreen) splashScreen.classList.add('hide');
                window.mobileDetailFloat.open(e.state.objectId);
                if (window.isLandscapeFloat && window.isLandscapeFloat()) { try{ detailOverlay.style.display=''; detailOverlay.classList.remove('open'); detailSheet.classList.remove('open'); }catch(e){} }
            } else {
                // Geen floating beschikbaar: oude sheet blijft alleen als allerlaatste terugval
                if (backdrop) {
                    backdrop.style.display = 'block';
                    setTimeout(() => backdrop.classList.add('open'), 10);
                }
                detailOverlay.style.display = 'block';
                setTimeout(() => {
                    detailOverlay.classList.add('open');
                    detailSheet.classList.add('open');
                    renderDetail(e.state.objectId);
                }, 10);
            }
        } else if (e.state.view === 'list' || e.state.view === 'map') {
            if (detailOverlay.classList.contains('open') && window.parent !== window) {
                window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: false }, '*');
            }
            detailSheet.classList.remove('open');
            detailOverlay.classList.remove('open');
            if (splashScreen) splashScreen.classList.add('hide');

            // Backdrop cleanup via single helper (checks favorites, filter, floating detail too)
            if (window.syncSharedBackdrop) window.syncSharedBackdrop();
            else {
                // fallback minimal
                setTimeout(function(){
                    if (backdrop && !filterOverlay.classList.contains('open')) backdrop.style.display = 'none';
                }, 400);
            }
            setTimeout(function(){
                detailOverlay.style.display = 'none';
            }, 400);

            if (window.mobileSheet) window.mobileSheet.restoreState();
        }
    } else {
        // Fallback if state is null (e.g., initial page load or unmanaged history entry)
        applyState({ view: 'map' }); // Default to map view
        
        if (filterOverlay && filterOverlay.classList.contains('open')) {
            window.hideFilterOverlay();
        } else if ((!isDesktopView() || (window.isLandscapeFloat && window.isLandscapeFloat())) && window.mobileFilterFloat && window.mobileFilterFloat.isOpen && window.mobileFilterFloat.isOpen()) {
            window.mobileFilterFloat.hideImmediate();
        }

        const favOverlayNull = document.getElementById('svr-favorites-overlay');
        if (favOverlayNull && favOverlayNull.classList.contains('open')) {
            window.hideFavoritesOverlay();
        }

        if (detailOverlay.classList.contains('open') && window.parent !== window) {
            window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: false }, '*');
        }

        detailSheet.classList.remove('open');
        detailOverlay.classList.remove('open');
        if (window.syncSharedBackdrop) window.syncSharedBackdrop();
        else if (backdrop) backdrop.classList.remove('open');
        if (splashScreen) splashScreen.classList.add('hide'); // Hide splash instantly on fallback

        setTimeout(function() {
            detailOverlay.style.display = 'none';
            if (window.syncSharedBackdrop) window.syncSharedBackdrop();
            else if (backdrop) backdrop.style.display = 'none';
        }, 400);
    }
};

// Toggle knop bestaat alleen nog op desktop, waar hij scroll-naar-boven doet.
// Op mobiel is hij verwijderd: vegen regelt het sheet in beide richtingen.
$('#toggleView').on('click', () => {
    if (!isDesktopView()) return;
    $('#list-container').animate({ scrollTop: 0 }, 400);
});

// Helper function to set desktop view mode
function setDesktopViewMode(mode) {
    // Op desktop is er maar één layout: kaart links, lijst/paneel rechts.
    // De body-class split-mode/map-only/list-only is niet meer nodig.
    // We houden 'split-mode' als standaard body-class voor backward compatibility.
    document.body.classList.remove('split-mode', 'map-only-mode', 'list-only-mode');
    document.body.classList.add('split-mode');
    isListView = false;

    // Sluit eventuele open panelen
    closeRightPanel();

    // Zorg dat de kaart de juiste grootte heeft
    setTimeout(() => {
        if (map && typeof map.invalidateSize === 'function') {
            map.invalidateSize();
        }
    }, 100);
}

/**
 * Opent een paneel rechts op desktop (detail of filter).
 * Sluit eerst het andere paneel als dat open is.
 * @param {'detail'|'filter'} type
 */
function openRightPanel(type) {
    const isDesktop = isDesktopView();
    if (!isDesktop) return; // Mobile heeft eigen logica

    const detailEl = document.getElementById('detail-container');
    const filterEl = document.getElementById('svr-filter-overlay');
    const favEl = document.getElementById('svr-favorites-overlay');

    // Sluit beide eerst (schone lei)
    if (window.parent !== window) {
        if (detailEl.classList.contains('open') && type !== 'detail') {
            window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: false }, '*');
        }
        if (filterEl.classList.contains('open') && type !== 'filter') {
            window.parent.postMessage({ type: 'svr-nav', panel: 'filter', open: false }, '*');
        }
        if (favEl.classList.contains('open') && type !== 'favorites') {
            window.parent.postMessage({ type: 'svr-nav', panel: 'favorites', open: false }, '*');
        }
    }

    detailEl.style.display = 'none';
    detailEl.classList.remove('open');
    filterEl.style.display = 'none';
    filterEl.classList.remove('open');
    favEl.style.display = 'none';
    favEl.classList.remove('open');

    // Toon de gevraagde met FLEX (belangrijk voor header fix)
    if (type === 'detail') {
        detailEl.style.display = 'flex';
        detailEl.classList.add('open');
    } else if (type === 'filter') {
        filterEl.style.display = 'flex';
        filterEl.classList.add('open');
    } else if (type === 'favorites') {
        favEl.style.display = 'flex';
        favEl.classList.add('open');
    }

    document.body.classList.add('panel-open');
    // Desktop: verberg toggle knop als paneel open is
    if (isDesktop) {
        $('#toggleView').hide();
    } else {
        // Mobile: toon sluit-icoon
        $('#toggleView i').attr('class', 'fas fa-xmark');
    }
}

/**
 * Sluit het actieve rechter paneel en toont de lijst weer.
 */
function closeRightPanel() {
    const isDesktop = isDesktopView();
    if (!isDesktop) return;

    const detailEl = document.getElementById('detail-container');
    const filterEl = document.getElementById('svr-filter-overlay');
    const favEl = document.getElementById('svr-favorites-overlay');

    if (window.parent !== window) {
        if (detailEl.classList.contains('open')) {
            window.parent.postMessage({ type: 'svr-nav', panel: 'detail', open: false }, '*');
        }
        if (filterEl.classList.contains('open')) {
            window.parent.postMessage({ type: 'svr-nav', panel: 'filter', open: false }, '*');
        }
        if (favEl.classList.contains('open')) {
            window.parent.postMessage({ type: 'svr-nav', panel: 'favorites', open: false }, '*');
        }
    }

    detailEl.style.display = 'none';
    detailEl.classList.remove('open');
    filterEl.style.display = 'none';
    filterEl.classList.remove('open');
    favEl.style.display = 'none';
    favEl.classList.remove('open');

    document.body.classList.remove('panel-open');
    // Desktop: verberg toggle knop (wordt getoond bij scrollen)
    $('#toggleView').hide().removeClass('visible');
}

// Expose voor gebruik in event handlers
window.closeRightPanel = closeRightPanel;

function syncLandscapeFloatClass() {
    var on = isDesktopView();
    document.body.classList.toggle('landscape-float', on);
    try { document.documentElement.classList.toggle('landscape-float-doc', on); } catch (e) {}
}
window.syncLandscapeFloatClass = syncLandscapeFloatClass;
window.isLandscapeFloat = function () { return isDesktopView() && document.body.classList.contains('landscape-float'); };

// Initialiseer desktop layout
if (isDesktopView()) {
    document.body.classList.add('split-mode');
    syncLandscapeFloatClass();
    // Forceer schone lei voor panelen
    closeRightPanel();
    // Zorg dat kaart correct geladen wordt
    setTimeout(() => { if (map) map.invalidateSize(); }, 200);
    // Toon locate button op desktop
    $('#locateBtn').show();
}

// Wissel bij het draaien van een tablet (rechtop <-> liggend) automatisch
// tussen de mobiele en de desktop-layout.
let lastDesktopMode = isDesktopView();
function applyViewportMode() {
    const nowDesktop = isDesktopView();
    syncLandscapeFloatClass();
    if (nowDesktop === lastDesktopMode) return;
    lastDesktopMode = nowDesktop;

    if (nowDesktop) {
        // Mobiel -> desktop (tablet liggend): split-layout activeren.
        document.body.classList.add('split-mode');
        document.body.classList.remove('map-only-mode', 'list-only-mode');
        // Mobiele applyState heeft containers mogelijk inline verborgen; op
        // desktop zijn beide panelen tegelijk zichtbaar.
        $('#map-container').show();
        $('#list-container').show();
        closeRightPanel();
    } else {
        // Desktop -> mobiel (tablet rechtop): panelen opruimen en terug naar map-view.
        document.body.classList.remove('split-mode', 'map-only-mode', 'list-only-mode', 'panel-open');
        ['detail-container', 'svr-filter-overlay', 'svr-favorites-overlay'].forEach(id => {
            const el = document.getElementById(id);
            if (el) { el.style.display = ''; el.classList.remove('open'); }
        });
        const backdrop = document.getElementById('svr-filter-backdrop');
        if (backdrop) { backdrop.style.display = 'none'; backdrop.classList.remove('open'); }
        try { history.replaceState({ view: 'map' }, "", window.location.pathname); } catch (e) {}
        applyState({ view: 'map' });
    }

    setTimeout(() => {
        if (map && typeof map.invalidateSize === 'function') {
            map.invalidateSize();
        }
    }, 200);
}

let resizeTimeout;
const handleViewportChange = () => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
        applyViewportMode();
        if (map && typeof map.invalidateSize === 'function') {
            map.invalidateSize();
        }
    }, 100);
};
window.addEventListener('resize', handleViewportChange);
const orientationQuery = window.matchMedia('(orientation: landscape)');
if (typeof orientationQuery.addEventListener === 'function') {
    orientationQuery.addEventListener('change', handleViewportChange);
} else if (typeof orientationQuery.addListener === 'function') {
    orientationQuery.addListener(handleViewportChange);
}
const $searchInput = $('#searchInput'); const $suggestionsList = $('#suggestionsList');

let suggestionsTouchStartY = 0;
$suggestionsList[0].addEventListener('touchstart', function(e) {
    if (e.touches.length !== 1) { suggestionsTouchStartY = 0; return; }
    suggestionsTouchStartY = e.touches[0].clientY;
}, { passive: true });
$suggestionsList[0].addEventListener('touchmove', function(e) {
    if (e.touches.length !== 1 || suggestionsTouchStartY === 0) return;
    const dy = e.touches[0].clientY - suggestionsTouchStartY;
    const atTop = this.scrollTop <= 0;
    const atBottom = this.scrollTop + this.clientHeight >= this.scrollHeight - 1;
    if ((atBottom && dy < 0) || (atTop && dy > 0)) {
        if (e.cancelable) e.preventDefault();
    }
}, { passive: false });

// Clear search input on click if it has a value
$searchInput.on('click', function() {
    if ($(this).val().length > 0) {
        $(this).val('');
        $suggestionsList.hide();
    }
});

// Trigger search on Enter key
$searchInput.on('keydown', function(e) {
    if (e.key === 'Enter') {
        $suggestionsList.hide();
        window.performSearch();
    }
});

let suggestionFetchToken = 0;
let suggestionDebounceTimer = null;

$searchInput.on('input', function() {
    const q = $(this).val();
    $('#searchResetBtn').toggle(q.length > 0);
    const fetchToken = ++suggestionFetchToken;
    clearTimeout(suggestionDebounceTimer);
    if (q.length < 3) { $suggestionsList.hide(); return; }

    const renderSuggestionList = function(suggestions) {
        $suggestionsList.empty();
        if (suggestions.length === 0) { $suggestionsList.hide(); return; }
        suggestions.forEach(suggestion => {
            const $li = $('<li class="suggestion-item"></li>');
            if (suggestion.type === 'camping') {
                $li.append($('<span class="suggestion-camp-icon"></span>'));
                $li.append(document.createTextNode(' ' + suggestion.label));
            } else {
                $li.text(`📍 ${suggestion.label}`);
            }
            $li.on('click', (e) => {
                e.stopPropagation();
                window._searchIntent = suggestion.type;
                // Campingobject van de suggestie meenemen: een server-
                // suggestie staat niet in de lokale index, dus alleen op
                // de naam zoeken zou hem missen.
                window._searchCamping = (suggestion.type === 'camping' && suggestion.camping) ? suggestion.camping : null;
                $searchInput.val(suggestion.type === 'place' ? suggestion.label : suggestion.value);
                $suggestionsList.hide();
                // Desktop: sluit een open detail-/filterpaneel zodat de zoekresultaten
                // zichtbaar worden en ruim de bijbehorende history-entry op.
                if (isDesktopView()) {
                    window.closeRightPanel();
                    if (history.state && (history.state.view === 'detail' || history.state.view === 'filters' || history.state.view === 'favorites')) {
                        history.back();
                    }
                }
                window.performSearch();
            });
            $suggestionsList.append($li);
        });
        $suggestionsList.show();
    };

    // Lokale suggesties direct tonen (plaatsen + campings uit de index)…
    const localSuggestions = window.getSuggestionsLocal(q);
    renderSuggestionList(localSuggestions);

    // …en daarna debounced server-campings aanvullen voor wat de lokale
    // index mist (buiten de 500 km-startlading). Alleen als de invoer nog
    // dezelfde is tegen de tijd dat de server antwoordt.
    if (!window.fetchServerCampingSuggestions) return;
    suggestionDebounceTimer = setTimeout(async function() {
        const serverSuggestions = await window.fetchServerCampingSuggestions(q);
        if (fetchToken !== suggestionFetchToken) return;
        if (normalizeSearchText($searchInput.val()) !== normalizeSearchText(q)) return;
        if (!serverSuggestions.length) {
            // Nog geen campinghit lokaal of op de server: dat wijst vaak op
            // een accentteken dat de server-LIKE niet vouwt ("kralovec" vs
            // "královec"). Haal dan eenmalig de globale index binnen en
            // toon opnieuw — de lokale index vouwt accenten wel.
            const hasLocalCamping = localSuggestions.some(s => s.type === 'camping');
            if (hasLocalCamping || !window.ensureGlobalCampingIndex) return;
            try { await window.ensureGlobalCampingIndex(); } catch (e) { return; }
            if (fetchToken !== suggestionFetchToken) return;
            if (normalizeSearchText($searchInput.val()) !== normalizeSearchText(q)) return;
            renderSuggestionList(window.getSuggestionsLocal(q).slice(0, 10));
            return;
        }
        const knownIds = new Set(localSuggestions.filter(s => s.type === 'camping').map(s => s.id));
        const extra = serverSuggestions.filter(s => !knownIds.has(s.id));
        if (!extra.length) return;
        renderSuggestionList([...localSuggestions, ...extra].slice(0, 10));
    }, 350);
});

// Campingnaam-zoek: actieve filters wissen zodat de camping altijd
// getoond wordt, ongeacht welke filters er actief waren.
function clearFiltersForCampingSearch() {
    if (window.currentFilters && window.currentFilters.length > 0) {
        window.currentFilters = [];
        const fOverlay = document.getElementById('svr-filter-overlay');
        if (fOverlay) fOverlay.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = false);
        const btn = document.getElementById('filterBtn');
        if (btn) { btn.style.background = 'white'; btn.style.color = '#333'; }
        const headerBar = document.getElementById('active-filters-bar');
        if (headerBar) headerBar.innerHTML = '';
        document.body.classList.remove('has-filters');
        const svrHeader = document.querySelector('.svr-header');
        if (svrHeader) svrHeader.classList.remove('has-filters');
    }
}

window.performSearch = async function(forceAPI = false) {
    if (isSearching) return;
    isSearching = true;

    // Hide keyboard
    $searchInput.blur();

    const q = $searchInput.val().trim();
    let sLat = 52.1326, sLng = 5.2913;

    // De intentie uit een suggestie-klik (eenmalig verbruiken). Bij een expliciet
    // gekozen plaats ('place') gaat de zoekopdracht altijd naar die plaats, bij een
    // expliciet gekozen camping ('camping') direct naar de lokale campingnamen.
    const searchIntent = window._searchIntent;
    window._searchIntent = null;
    // Door een suggestie-klik meegegeven campingobject (ook voor server-
    // suggesties van buiten de lokale index); eenmalig verbruiken.
    const presetCamping = window._searchCamping;
    window._searchCamping = null;

    // Expliciet gekozen camping-suggestie: direct op naam zoeken. Het
    // meegegeven object heeft voorrang (kan van de server komen en dus
    // ontbreken in de lokale index); bij één match wordt zo nodig eerst
    // de buurt van die camping geladen.
    if (searchIntent === 'camping' && q) {
        const matches = (presetCamping && presetCamping.id)
            ? [presetCamping]
            : window.findLocalCampingMatches(q);
        if (matches.length > 0) {
            clearFiltersForCampingSearch();
            if (matches.length === 1) {
                const match = await window.ensureCampingNeighbourhood(matches[0]);
                renderCampingResults(match ? [match] : matches, { campingName: true });
            } else {
                renderCampingResults(matches, { campingName: true });
            }
            isSearching = false;
            return;
        }
    }

    // Plaats-primair: de zoekhulp is vooral op plaatsnaam gericht, dus eerst
    // de plaats proberen te geocoden — niet eerst naar campingnamen kijken.
    let coords = null;
    if (q) {
        coords = await window.getCoordinatesWeb(q);
        if (coords) {
            sLat = coords.latitude; sLng = coords.longitude;
        }
    } else if (currentUserLatLng) {
        sLat = currentUserLatLng.lat; sLng = currentUserLatLng.lng;
    }

    // Plaats niet gevonden: val terug op campingnamen (niet bij een
    // expliciet gekozen plaats-suggestie). Eerst de lokale index (werkt
    // offline); mist de camping daarin — bv. buiten de 500 km-startlading
    // — dan alsnog serverbreed op naam/plaats zoeken.
    if (!coords && q && searchIntent !== 'place') {
        let matches = window.findLocalCampingMatches(q);
        if (matches.length === 0 && navigator.onLine) {
            try {
                const serverMatches = await window.fetchCampingObjects(null, null, { search: q, noGeo: true, ignoreFilters: true });
                if (serverMatches && serverMatches.length > 0) matches = serverMatches.slice(0, 50);
            } catch (e) {
                logDebug("Server-naamzoek mislukt: " + e.message);
            }
        }
        if (matches.length === 0 && navigator.onLine && window.ensureGlobalCampingIndex) {
            // Server-LIKE is teken-exact (accenten vouwen niet): alsnog de
            // globale index binnenhalen en accent-ongevoelig lokaal zoeken.
            try {
                await window.ensureGlobalCampingIndex();
                matches = window.findLocalCampingMatches(q);
            } catch (e) {
                logDebug("Globale campingindex laden mislukt: " + e.message);
            }
        }
        if (matches.length > 0) {
            clearFiltersForCampingSearch();
            if (matches.length === 1) {
                const match = await window.ensureCampingNeighbourhood(matches[0]);
                renderCampingResults(match ? [match] : matches, { campingName: true });
            } else {
                renderCampingResults(matches, { campingName: true });
            }
            isSearching = false;
            return;
        }
    }

    // Echte foutmelding als noch plaats noch campingnaam iets opleverde.
    if (q && !coords) {
        const originalPlaceholder = $searchInput.attr('placeholder');
        const notFoundMsg = !navigator.onLine ? 'Geen internetverbinding...' : 'Plaats niet gevonden...';
        $searchInput.val('').attr('placeholder', notFoundMsg).addClass('search-error');
        setTimeout(() => {
            $searchInput.attr('placeholder', originalPlaceholder).removeClass('search-error');
        }, 3000);
        isSearching = false;
        return;
    }

    // Landfilter zonder plaatszoekopdracht: er is geen zoekcentrum om te
    // markeren (de resultaten zijn het hele land, zie renderResults), dus
    // geen rode punaise op het Nederlandse startpunt laten staan.
    const countryOnlySearch = !coords && window.filterParamsFromGuids ?
        window.filterParamsFromGuids(window.currentFilters || []).country : null;
    if (countryOnlySearch && centerMarker) { map.removeLayer(centerMarker); centerMarker = null; }

    // Update de rode punaise naar de nieuwe locatie
    if (!countryOnlySearch) {
    if (centerMarker) map.removeLayer(centerMarker);
    centerMarker = L.marker([sLat, sLng], {
        icon: L.divIcon({
            className: 'search-marker',
            html: '<i class="fa-solid fa-map-pin" style="color:#c0392b;font-size:30px;"></i>',
            iconSize:[30,30],
            iconAnchor:[15,30]
        }),
        zIndexOffset: 2000
    }).addTo(map);
    }

    // UNIFIED SEARCH & FILTER LOGIC (API Delivery)
    logDebug(`Unified Search/Filter: ${q ? "Zoeken naar " + q : "Alleen filters"}`);
    try {
        // Zonder gebouwde filterlookup kunnen actieve filterchips niet naar
        // API-params vertaald worden. Haal de filterdata dan alsnog binnen
        // (cache-eerst; netwerk alleen als de cache verlopen is).
        if ((window.currentFilters || []).length > 0 && !window._filterLookup && window.fetchFilterData) {
            await window.fetchFilterData();
        }
        const objects = await window.fetchCampingObjects(sLat, sLng);
        objects.sort((a, b) => a.distM - b.distM);
        window.staticCampsites = objects;
        window.skipFitBounds = false;
        const placeName = (q && coords) ? q.split(" (")[0].split(",")[0].trim() : null;
        const activeCountries = window.filterParamsFromGuids ?
            (window.filterParamsFromGuids(window.currentFilters || []).countries || []) : [];
        renderResults(objects, sLat, sLng, { showRelevance: true, placeName: placeName, countries: (!placeName && activeCountries.length) ? activeCountries : null });
        window.hasDataOnScreen = true;

        // Zorg dat er op mobiel een history-entry bovenop ligt waarop de
        // Android-backknop kan landen. Zonder die entry is de lijst na één
        // terugdruk (die het sheet sluit) al bij het laatste entry, en dan
        // herlaadt de volgende druk de pagina: de zoekopdracht in het
        // zoekveld is dan weg. Bij herhaald zoeken/filteren vervangen we
        // dezelfde entry, zodat de stapel niet groeit.
        if (!isDesktopView() && !(history.state && history.state.__svrSearch)) {
            history.pushState({ view: 'map', __svrSearch: true }, "", window.location.pathname);
        }
    } catch (e) {
        logDebug("Zoekfout: " + e.message);
    } finally {
        isSearching = false;
        setTimeout(() => map.invalidateSize(), 500);
    }
}

// renderDetail — reconstructs the ORIGINAL PWA detail page look from API JSON.
// Structure/styles mirror the svr.nl object page that the original PWA embedded:
// sticky yellow close-header, swiper photo carrousel, yellow section bars,
// object_pricing table, restorelines facilities, contact/footer blocks.
async function renderDetail(objectId) {
    const detailSheet = document.querySelector('#detail-container .detail-sheet-content');
    const splashScreen = document.getElementById('detail-splash');

    // Zorg dat de splash zichtbaar blijft tot de inhoud klaar is
    if (splashScreen) {
        splashScreen.classList.remove('hide');
    }

    try {
        const apiBase = window.API_BASE || 'https://svr-backend.e60-manuels.workers.dev';
        const detailUrl = `${apiBase}/api/objects/${objectId}`;
        logDebug(`Detail laden via API: ${detailUrl}`);
        let data = window._detailCache[objectId];
        if (!data) {
            const res = await fetch(detailUrl);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            data = await res.json();
            window._detailCache[objectId] = data;
        } else {
            logDebug("Detail uit cache geladen.");
        }
        const obj = data.object || {};
        const p = obj.properties || {};
        const coords = (obj.geometry && obj.geometry.coordinates) || [];
        const lat = coords.length > 1 ? coords[1] : null;
        const lng = coords.length > 1 ? coords[0] : null;

        const name = p.name || 'Onbekende camping';
        const city = p.city || '';
        const adres = p.adres || '';
        const zipcode = p.zipcode || '';
        const country = p.country_full || '';
        const description = String(p.description || p.short_description || '')
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/\r?\n/g, '<br>');
        const images = (Array.isArray(p.images) ? p.images : []).filter(u => typeof u === 'string' && u).map(u => /^https?:\/\//.test(u) ? u : apiBase + u);
        const facList = (Array.isArray(p.facilities) ? p.facilities : []).filter(s => typeof s === 'string' && s);
        const tariffs = (p.tarieven && typeof p.tarieven === 'object') ? p.tarieven : {};
        const canReserve = (String(p.reservering) === '1' || p.reservering === true || parseInt(p.reservering) > 0);
        const phone = p.tel || '';
        const email = p.email || '';
        const url = p.url || '';
        const zipCity = [zipcode, city].filter(s => String(s).trim()).map(s => String(s).toUpperCase()).join(', ');

        function escapeHtml(str) {
            return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }

        // Maak de omschrijving schoon: de API-beschrijving bevat vaak vooraan
        // een herhaalde campingnaam + 'Favoriet'-knop (uit een scraped pagina).
        // Daarnaast worden lange <br>-reeksen teruggebracht, zodat alinea's op
        // <br><br> en lijstregels op een enkele <br> uitkomen zoals op svr.nl.
        function cleanDetailDescription(raw) {
            const nameCmp = String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
            let s = String(raw || '').replace(/<br\s*\/?>/gi, '<br>');
            let blocks = s.split('<br>').map(b => b.replace(/&nbsp;/gi, ' ').trim()).filter(Boolean);
            const favIdx = blocks.findIndex(b => b.toLowerCase().replace(/\s+/g, ' ') === 'favoriet');
            if (favIdx > 0) {
                let end = favIdx;
                for (let i = favIdx + 1; i < blocks.length; i++) {
                    if (blocks[i].toLowerCase().replace(/\s+/g, ' ') === nameCmp || blocks[i].toLowerCase().replace(/\s+/g, ' ') === 'favoriet') {
                        end = i;
                    } else {
                        break;
                    }
                }
                blocks = blocks.slice(end + 1);
            }
            let out = blocks[0] || '';
            for (let i = 1; i < blocks.length; i++) {
                const b = blocks[i];
                out += (b.charAt(0) === '-' ? '<br>' : '<br><br>') + b;
            }
            return out;
        }

        function toDMS(coord, isLat) {
            const abs = Math.abs(coord);
            const d = Math.floor(abs);
            const mFloat = (abs - d) * 60;
            const m = Math.floor(mFloat);
            const s = Math.round((mFloat - m) * 60);
            const dir = isLat ? (coord >= 0 ? 'N' : 'S') : (coord >= 0 ? 'E' : 'W');
            return `${d}° ${m}' ${s}" ${dir}`;
        }

        // SVR-richttarief munt(en): het euro-cirkel icoon zoals op svr.nl
        const COIN_SVG = (n) => {
            let html = '';
            for (let i = 0; i < n; i++) {
                html += `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" style="width: 24px; display: inline; fill: #FDCC01; margin-top: -4px;"><path fill-rule="evenodd" d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25Zm-1.902 7.098a3.75 3.75 0 0 1 3.903-.884.75.75 0 1 0 .498-1.415A5.25 5.25 0 0 0 8.005 9.75H7.5a.75.75 0 0 0 0 1.5h.054a5.281 5.281 0 0 0 0 1.5H7.5a.75.75 0 0 0 0 1.5h.505a5.25 5.25 0 0 0 6.494 2.701.75.75 0 1 0-.498-1.415 3.75 3.75 0 0 1-4.252-1.286h3.001a.75.75 0 0 0 0-1.5H9.075a3.77 3.77 0 0 1 0-1.5h3.675a.75.75 0 0 0 0-1.5h-3c.105-.14.221-.274.348-.402Z" clip-rule="evenodd"></path></svg>`;
            }
            return html;
        };

        const catCoins = (v) => COIN_SVG(Math.max(0, parseInt(v) || 0));

        // Tarieven: hoofdprijzen (Laagseizoen/Hoogseizoen) vs "Overige Tarieven" tabel
        const mainTariffKeys = ['Laagseizoen', 'Hoogseizoen', 'Gehele Seizoen'];
        const tariffValues = [];
        const otherTariffs = [];
        let tariffHeader = 'Normaal';
        Object.entries(tariffs).forEach(([k, v]) => {
            if (mainTariffKeys.includes(k)) {
                tariffValues.push({ key: k, val: String(v == null ? '' : v) });
            } else if (String(k).toLowerCase() === 'overige tarieven') {
                tariffHeader = String(v == null ? 'Normaal' : v);
            } else {
                otherTariffs.push({ key: k, val: String(v == null ? '' : v) });
            }
        });
        const formatPrice = (v) => {
            v = String(v || '').trim();
            if (!v) return '';
            if (v.indexOf('€') !== -1 || v.indexOf('EUR') !== -1) return v;
            return /^[\d.,]+$/.test(v) ? '€ ' + v : v;
        };
        const overigeCell = (v) => {
            v = String(v || '').trim();
            // Lege waarde = inbegrepen in het normale tarief. Inline vinkje:
            // het oude externe plaatje (svr.nl/px/ok.jpg) bestaat niet meer.
            if (!v) return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2f9e44" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px;" role="img" aria-label="Inbegrepen"><path d="M4 12.5l5 5L20 6.5"/></svg>`;
            return escapeHtml(formatPrice(v));
        };

        // Container-CSS staat nu statisch in css/local_style.css (was inline)

        // Sticky gele close-header, exact zoals in de originele PWA
        const closeBtn = `<div class="detail-header" style="position: sticky; top: 0; background: #FDCC01; padding: 10px; display: flex; flex-direction: column; align-items: center; justify-content: flex-start; z-index: 10001; box-shadow: 0 2px 5px rgba(0,0,0,0.1); cursor: grab;">
            <div style="width: 40px; height: 5px; background: #BBB; border-radius: 3px; margin-bottom: 8px;"></div>
            <div style="width: 100%; display: flex; justify-content: space-between; align-items: center; padding: 0 5px;">
                <button onclick="window.handleDetailBack()" style="background: none; border: none; font-size: 20px; cursor: pointer; padding: 5px; color: #333;"><i class="fas fa-arrow-left"></i></button>
                <h3 style="margin: 0; font-family: 'Befalow'; color: #333; font-size: 1.2rem;">Camping Details</h3>
                <div style="width: 30px;"></div>
            </div>
        </div>`;

        // Reserveringsformulier exact zoals op de svr.nl objectpagina; verzending via e-mail
        const reserveForm = canReserve ? `
        <div class="card p-2 border-radius" id="aanvraag">
            <p class="p-0 pt-0 m-0 pb-0 text-center">
                <span class="text-center mx-auto befalow" style="font-size: 33px; text-transform: capitalize; padding: 2rem; line-height: 5rem; font-family: Befalow, sans-serif !important;">
                    Reserveringsaanvraag
                </span>
            </p>
            <p>
                U kunt bij deze camping direct een reserveringsaanvraag doen. De camping neemt dan zo spoedig mogelijk contact met u op.
                <br><br>
                <strong>Let op:</strong><br>
                Dit is geen definitieve reservering.
            </p>
            <div class="row">
                <div class="col-sm-6 text-center">
                    <h3 class="befalow" style="font-family: Befalow, sans-serif !important; font-size: 20px;">Aankomstdatum</h3>
                    <input type="date" oninput="window.validateReserveringForm()" id="start_date" placeholder="dd/mm/yyyy" value="" class="form-control">
                </div>
                <div class="col-sm-6 text-center">
                    <h3 class="befalow" style="font-family: Befalow, sans-serif !important; font-size: 20px;">Vertrekdatum</h3>
                    <input type="date" oninput="window.validateReserveringForm()" id="end_date" placeholder="dd/mm/yyyy" class="form-control">
                </div>
            </div>

            <div class="row">
                <div class="col-sm-6">
                    <small>Contact Naam:</small> <br>
                    <div class="input-group">
                        <input type="text" oninput="window.validateReserveringForm()" id="contact_name" class="form-control">
                    </div>
                </div>
                <div class="col-sm-6">
                    <small>Contact mailadres:</small> <br>
                    <div class="input-group">
                        <input type="text" style="text-transform: lowercase;" oninput="window.validateReserveringForm()" id="contact_email" class="form-control">
                    </div>
                </div>
            </div>

            <div class="row">
                <div class="col-sm-6">
                    <small>Aantal personen:</small> <br>
                    <div class="input-group">
                        <input type="number" min="1" oninput="window.validateReserveringForm()" id="persons" class="form-control" value="1">
                    </div>
                </div>
                <div class="col-sm-6">
                    <small>Contact telefoonnummer:</small> <br>
                    <div class="input-group">
                        <input type="text" id="contact_phone" oninput="window.validateReserveringForm()" class="form-control">
                    </div>
                </div>
            </div>

            <small> Met welk kampeermiddel komt u?</small>
            <select class="form-select" id="kampeermiddel">
                <option>Caravan</option>
                <option>Camper</option>
                <option>Tent</option>
                <option>Vouwwagen</option>
                <option>Anders</option>
            </select>

            <small> Neemt u een huisdier mee?</small>
            <select class="form-select" id="huisdier">
                <option>Nee</option>
                <option>Ja, 1 hond</option>
                <option>Ja, 2 honden</option>
                <option>Ja, ander dier</option>
            </select>

            <small>Donateursnummer</small>
            <input type="text" class="form-control" id="donateursnummer">
            <hr>
            <small class="mt-4">Opmerkingen:</small>
            <textarea class="form-control" id="notes" rows="4"></textarea>
            <br>
            <button disabled="" class="btn btn-svr-blue border-radius" id="send_button" onclick="window.detailReserveringSubmit('${escapeHtml(email)}', '${escapeHtml(name)}')">
                Reservering aanvragen
            </button>
        </div>` : '';

        // --- svr.nl objectpagina structuur, gereconstrueerd uit de API-data ---
        const bodyParts = [];

        bodyParts.push(`<div class="container-fluid pt-0">`);
        bodyParts.push(`<div class="row">`);
        bodyParts.push(`<div class="col-sm-8 p-4 pt-2">`);

        bodyParts.push(`<a class="btn btn-light mt-4 ms-4" href="https://www.svr.nl/objects" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-arrow-left"></i><span class="d-none d-lg-inline-block"> Terug naar overzicht </span></a>`);
        bodyParts.push(`<br><br>`);

        // Titel + omschrijving
        bodyParts.push(`<div class="card p-3 fw-light" style="display: block; border-radius: 0 15px 15px 0; border: 1px solid rgba(0,0,0,.1); font-size: 12pt; background-color: white; color: #2e2e2e;">`);
        bodyParts.push(`<div>`);
        bodyParts.push(`<div class="veeg-yellow d-inline-block float-left text-center veeg-campings" style="text-transform: capitalize; background-size: 100% 100%;"><h1 class="befalow float-center" style="font-family: Befalow, sans-serif !important;">${escapeHtml(name)}</h1></div>`);
        bodyParts.push(`<h1 class="float-right d-inline-block"><button class="btn btn-light shadow-none ml-auto" id="heart_${objectId}" title="Favoriet (offline opgeslagen)" style="color: #d11a2a;" onclick="window.toggleSVRFavorite('${objectId}'); return false;"><i class="${window.isSVRFavorite(objectId) ? 'fa-solid' : 'fa-regular'} fa-heart" aria-hidden="true"></i> Favoriet</button></h1>`);
        bodyParts.push(`</div>`);
        bodyParts.push(`<hr style="color: rgba(0,0,0,.2)">`);
        if (description && String(description).trim()) {
            bodyParts.push(cleanDetailDescription(String(description).trim()));
        }
        bodyParts.push(`</div>`);

        // Faciliteiten (gele balk + restorelines in 2 kolommen, zoals svr.nl dit aanlevert)
        if (facList.length > 0) {
            bodyParts.push(`<div class="p-3">`);
            bodyParts.push(`<div class="row">`);
            bodyParts.push(`<div class="col-sm-12">`);
            bodyParts.push(`<div class="p-2" style="background-color:#FDCC01;"><h5>Faciliteiten:</h5></div>`);
            bodyParts.push(`<div class="row w-100">`);
            const mid = Math.ceil(facList.length / 2);
            [facList.slice(0, mid), facList.slice(mid)].forEach(col => {
                if (col.length === 0) return;
                bodyParts.push(`<div class="restorelines col-sm-6">` + col.map(f => `- ${f} <br>`).join(`\n`) + `</div>`);
            });
            bodyParts.push(`</div>`);
            bodyParts.push(`</div>`);
            bodyParts.push(`</div>`);
            bodyParts.push(`</div>`);
        }

        // Foto-carrousel (swiper, 240px hoog zoals de originele PWA)
        if (images.length > 0) {
            bodyParts.push(`<div class="swiper svr-detail-swiper" style="width: 100%; height: 240px; background: rgb(248, 248, 248); position: relative; touch-action: pan-y; overflow: hidden; margin-bottom: 20px;">`);
            bodyParts.push(`<div class="swiper-wrapper">` + images.map((img, idx) => `
                <div class="swiper-slide" style="display: flex; align-items: center; justify-content: center; width: 100%; height: 100%;"><img src="${escapeHtml(img)}" loading="lazy" style="max-width: 100%; max-height: 100%; object-fit: contain;"></div>`).join('') + `</div>`);
            bodyParts.push(`<div class="swiper-pagination"></div>`);
            bodyParts.push(`<div class="swiper-button-prev"></div>`);
            bodyParts.push(`<div class="swiper-button-next"></div>`);
            bodyParts.push(`</div>`);
        }

        bodyParts.push(`<div class="row"></div>`);

        // Tarieven
        if (tariffValues.length > 0 || otherTariffs.length > 0) {
            bodyParts.push(`<div class="p-2 object_pricing" style="font-size: 19px;">`);
            if (tariffValues.length > 0) {
                bodyParts.push(`<br><strong>Tarief</strong><br>`);
                tariffValues.forEach(t => {
                    bodyParts.push(`- ${escapeHtml(t.key)}: ${formatPrice(t.val) ? escapeHtml(formatPrice(t.val)) : '&nbsp;'}<br>`);
                });
                bodyParts.push(`<br>`);
            }
            if (otherTariffs.length > 0) {
                bodyParts.push(`<table><tbody><tr><td style="width:380px"><p style="margin:0;font-weight:bold;"><strong>Overige Tarieven</strong></p></td><td style="width:50px; text-align: right; margin-right: 1em;">${escapeHtml(tariffHeader)}</td></tr>`);
                otherTariffs.forEach(t => {
                    bodyParts.push(`<tr><td style="width:380px">- ${escapeHtml(t.key)}</td><td style="width:50px; text-align: right; margin-right: 1em;">${overigeCell(t.val)}</td><td style="width:50px; text-align: right; margin-right: 1em;"></td></tr>`);
                });
                bodyParts.push(`</tbody></table>`);
            }
            bodyParts.push(`</div>`);
        }

        // SVR-richttarief categorie
        const catLaag = parseInt(p.tar_cat_laag) || 0;
        const catHoog = parseInt(p.tar_cat_hoog) || 0;
        if (catLaag > 0 || catHoog > 0) {
            const infoText = `<strong>Richttarief p.n. (2 pers.)</strong><br>NL: L €21,90 / H €22,90<br>Buitenland: L €28 / H €30 <br>Incl. kampeermiddel, 4 kWh elektra douche & wifi. <br>Excl. toeristenbelasting & huisdier`;
            bodyParts.push(`<div class="p-2 mt-4">`);
            bodyParts.push(`<strong>SVR-richttarief categorie <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" style="display: inline; width: 24px; margin-top: -4px; height: 24px;" data-bs-toggle="tooltip" data-bs-custom-class="popover-left" data-bs-html="true" title="${escapeHtml(infoText).replace(/"/g, '&quot;')}"><path fill-rule="evenodd" d="M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12Zm11.378-3.917c-.89-.777-2.366-.777-3.255 0a.75.75 0 0 1-.988-1.129c1.454-1.272 3.776-1.272 5.23 0 1.513 1.324 1.513 3.518 0 4.842a3.75 3.75 0 0 1-.837.552c-.676.328-1.028.774-1.028 1.152v.75a.75.75 0 0 1-1.5 0v-.75c0-1.279 1.06-2.107 1.875-2.502.182-.088.351-.199.503-.331.83-.727.83-1.857 0-2.584ZM12 18a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Z" clip-rule="evenodd"></path></svg>:</strong><br>`);
            if (catLaag > 0) bodyParts.push(`<div style="font-size: 95%;">- Laagseizoen: ${catCoins(catLaag)}</div>`);
            if (catHoog > 0) bodyParts.push(`<div style="font-size: 95%; margin-top: .2em;">- Hoogseizoen: ${catCoins(catHoog)}</div>`);
            bodyParts.push(`</div>`);
        }

        // Reserveringsaanvraag (indien de camping dit aanbiedt)
        bodyParts.push(reserveForm);

        bodyParts.push(`</div>`);

        // Rechterkolom: contact + GPS/Routebeschrijving
        bodyParts.push(`<div class="col-sm-4 pt-5">`);
        bodyParts.push(`<div class="card mt-5 text-center border-radius p-2">`);
        bodyParts.push(`<strong style="text-transform: capitalize;">${escapeHtml(name)}</strong><br>`);
        if (adres) bodyParts.push(`<span>${escapeHtml(adres)}</span>`);
        if (zipCity) bodyParts.push(`<span>${escapeHtml(zipCity)}</span>`);
        if (country) bodyParts.push(`<span>${escapeHtml(country)}</span>`);
        bodyParts.push(`<br>`);
        if (phone) bodyParts.push(`Tel: ${escapeHtml(phone)} <br>`);
        bodyParts.push(`<br>`);
        if (email) bodyParts.push(`E-mail: ${escapeHtml(email)}`);
        bodyParts.push(`<br><br>`);
        const websiteUrl = /^https?:\/\//.test(url) ? url : url ? 'https://' + url : '';
        if (websiteUrl) {
            bodyParts.push(`<a href="${escapeHtml(websiteUrl)}" target="_blank" class="btn btn-light befalow border-radius" style="background-color: rgb(0, 139, 211); color: white; font-size: 16pt; font-family: Befalow, sans-serif !important;" rel="noopener noreferrer"> Bekijk website </a>`);
        }
        bodyParts.push(`</div>`);
        if (lat !== null && lng !== null && !isNaN(lat) && !isNaN(lng)) {
            bodyParts.push(`<div class="card text-center border-radius p-2">`);
            bodyParts.push(`<br><strong>GPS</strong>`);
            bodyParts.push(`<small>${toDMS(lat, true)} ${toDMS(lng, false)}</small>`);
            bodyParts.push(`<small>${lat.toFixed(4)}, ${lng.toFixed(4)}</small>`);
            bodyParts.push(`<br>`);
            bodyParts.push(`<a href="https://www.google.nl/maps/search/${lat},${lng}" target="_blank" class="btn btn-light befalow border-radius" style="background-color: rgb(0, 139, 211); color: white; font-size: 16pt; font-family: Befalow, sans-serif !important;" rel="noopener noreferrer"> Routebeschrijving </a>`);
            bodyParts.push(`</div>`);
        }
        bodyParts.push(`</div>`);
        bodyParts.push(`</div>`);

        // Blauwe svr.nl-footer
        bodyParts.push(`<div class="container-fluid footer p-5">`);
        bodyParts.push(`<div class="container">`);
        bodyParts.push(`<div class="row">`);
        bodyParts.push(`<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Informatie</h3>`);
        bodyParts.push(`<a href="https://www.svr.nl/veelgestelde-vragen" class="link-dark" target="_blank" rel="noopener noreferrer">Veel gestelde vragen</a> <br>`);
        bodyParts.push(`<a href="https://www.svr.nl/privacy" class="link-dark" target="_blank" rel="noopener noreferrer">Privacy</a> <br>`);
        bodyParts.push(`<a href="https://www.svr.nl/algemene-voorwaarden" class="link-dark" target="_blank" rel="noopener noreferrer">Algemene voorwaarden</a> <br>`);
        bodyParts.push(`<a href="https://svrcamping.de/" class="link-dark" target="_blank" rel="noopener noreferrer">Duitse website</a> <br></div>`);
        bodyParts.push(`<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Voor campings</h3>`);
        bodyParts.push(`<a href="https://www.svr.nl/boeren" class="link-dark" target="_blank" rel="noopener noreferrer">Ook SVR camping worden?</a> <br></div>`);
        bodyParts.push(`<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Contact SVR</h3>`);
        bodyParts.push(`<a href="tel:0183352741" class="link-dark">0183 352741</a> <br><br>`);
        bodyParts.push(`<a href="mailto:info@svr.nl" class="link-dark">info@svr.nl</a></div>`);
        bodyParts.push(`<div class="col-sm-3"><h3 class="befalow" style="font-family: Befalow, sans-serif !important;">Volg ons <a target="_blank" href="https://www.facebook.com/stichtingvrijerecreatie.svr/" style="color: black !important;" rel="noopener noreferrer"><i class="fab fa-facebook" style="font-size: 25pt" aria-hidden="true"></i></a></h3></div>`);
        bodyParts.push(`</div>`);
        bodyParts.push(`</div>`);
        bodyParts.push(`</div>`);

        bodyParts.push(`</div>`);

        const tempDiv = document.createElement('div');
        tempDiv.className = 'injected-detail-content';
        tempDiv.insertAdjacentHTML('beforeend', bodyParts.join(''));

        // Verwijder oude content (maar behoud de splash)
        const elementsToClear = Array.from(detailSheet.children).filter(el => el.id !== 'detail-splash');
        elementsToClear.forEach(el => el.remove());

        if (splashScreen) splashScreen.classList.add('hide');
        detailSheet.insertAdjacentHTML('afterbegin', closeBtn);
        detailSheet.appendChild(tempDiv);

        // Swipe-om-te-sluiten, net als de originele PWA
        if (window.enableSwipeToClose) window.enableSwipeToClose(detailSheet, window.handleDetailBack, '.detail-header');

        // Swiper carrousel initialiseren (lazy geladen beelden inbegrepen)
        const swiperEl = tempDiv.querySelector('.svr-detail-swiper');
        if (swiperEl && !swiperEl.dataset.swiperInitialized && typeof Swiper !== 'undefined') {
            swiperEl.dataset.swiperInitialized = 'true';
            try {
                new Swiper(swiperEl, {
                    direction: 'horizontal',
                    loop: images.length > 1,
                    speed: 400,
                    roundLengths: true,
                    lazy: false,
                    preloadImages: true,
                    pagination: { el: '.swiper-pagination', clickable: true },
                    navigation: { nextEl: '.swiper-button-next', prevEl: '.swiper-button-prev' },
                    threshold: 10,
                    touchStartPreventDefault: false,
                    on: {
                        init: function () {
                            const self = this;
                            setTimeout(() => self.update(), 500);
                            setTimeout(() => self.update(), 1500);
                        }
                    }
                });
                logDebug("Detail Swiper geïnitialiseerd.");
            } catch (e) {
                logDebug("Swiper fout: " + e.message);
            }
        }

        // Bootstrap tooltips initialiseren indien beschikbaar
        if (typeof bootstrap !== 'undefined' && bootstrap.Tooltip) {
            tempDiv.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(el => new bootstrap.Tooltip(el));
        }
    } catch (e) {
        logDebug("Detail Fout: " + e.message);
        if (splashScreen) splashScreen.classList.add('hide');
        const elementsToClear = Array.from(detailSheet.children).filter(el => el.id !== 'detail-splash');
        elementsToClear.forEach(el => el.remove());
        const detailErrorMsg = !navigator.onLine
            ? 'Detailpagina\'s zijn alleen beschikbaar met een internetverbinding.'
            : e.message;
        detailSheet.insertAdjacentHTML('afterbegin', `<div class="detail-header" style="position: sticky; top: 0; background: #FDCC01; padding: 10px; display: flex; align-items: center; justify-content: space-between; z-index: 10001; box-shadow: 0 2px 5px rgba(0,0,0,0.1); cursor: grab;"><button onclick="window.handleDetailBack()" style="background: none; border: none; font-size: 20px; cursor: pointer; padding: 5px; color: #333;"><i class="fas fa-arrow-left"></i></button><h3 style="margin: 0; font-family: 'Befalow'; color: #333; font-size: 1.2rem;">Camping Details</h3><div style="width: 30px;"></div></div>`);
        detailSheet.insertAdjacentHTML('beforeend', `<div style="padding:40px;text-align:center;"><h3>${!navigator.onLine ? 'Geen internetverbinding' : 'Fout'}</h3><p>${detailErrorMsg}</p><button onclick="window.handleDetailBack()">Terug</button></div>`);
    }
}

// Validatie + mailto-afhandeling van het reserveringsformulier in de detailpagina
window.validateReserveringForm = function() {
    const btn = document.getElementById('send_button');
    if (!btn) return;
    const val = (id) => (document.getElementById(id) || {}).value;
    const required = ['start_date', 'end_date', 'contact_name', 'contact_email', 'persons'];
    const ok = required.every(id => String(val(id) || '').trim() !== '');
    btn.disabled = !ok;
};

window.detailReserveringSubmit = function(email, campingName) {
    const val = (id) => (document.getElementById(id) || {}).value || '';
    const subject = 'Reserveringsaanvraag ' + (campingName || '');
    const body = [
        'Aankomstdatum: ' + val('start_date'),
        'Vertrekdatum: ' + val('end_date'),
        'Contact Naam: ' + val('contact_name'),
        'Contact mailadres: ' + val('contact_email'),
        'Aantal personen: ' + val('persons'),
        'Contact telefoonnummer: ' + val('contact_phone'),
        'Kampeermiddel: ' + val('kampeermiddel'),
        'Huisdier: ' + val('huisdier'),
        'Donateursnummer: ' + val('donateursnummer'),
        'Opmerkingen: ' + val('notes')
    ].join('\n');
    window.open('mailto:' + encodeURIComponent(email) + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body), '_self');
};
// Bouwt één camping-marker met dezelfde popup-opmaak als de zoekresultaten.
// Herbruikt door renderResults en door de fallback in focusOnMarker, die markers
// toevoegt wanneer een camping (nog) niet op de kaart staat.
function buildCampingMarker(obj) {
    const g = obj.geometry; if (!g || !g.coordinates) return null;
    const lat = g.coordinates[1], lng = g.coordinates[0];
    const p = obj.properties;
    const safeName = btoa(unescape(encodeURIComponent(p.name)));
    const marker = L.marker([lat, lng]);
    marker.objId = obj.id; // Store ID for reliable lookup
    marker.camping = obj;

    const address = p.address ? `${p.address}, ${p.city}` : p.city;
    // Bereken afstand: bij normale zoekopdracht vanaf het zoekcentrum, in favorieten-context
    // (suppressDistance) vanaf de GPS-positie van de gebruiker.
    const distDisplay = window.suppressDistance && currentUserLatLng
        ? (calculateDistance(currentUserLatLng.lat, currentUserLatLng.lng, lat, lng) / 1000).toFixed(1)
        : (obj.distM / 1000).toFixed(1);
    const distLine = window.suppressDistance && !currentUserLatLng
        ? ''
        : `<div style="font-size: 13px; color: #333; margin-top: 2px;"><i class="fa-solid fa-map-pin" style="color: #c0392b;"></i> Afstand: ${distDisplay} km</div>`;

    const popup = `<div style="min-width: 220px;">
        <div style="word-wrap: break-word; margin-top: -5px;">
            <h5 onclick="window.showSVRDetailPage('${obj.id}', 'map')" style="margin: 0; padding: 0; font-family: 'Befalow', sans-serif; font-size: 25px; font-weight: normal; color: #008AD3; cursor: pointer;">${p.name}</h5>
            <div style="font-size: 13px; color: #666; margin-top: 0px;">${address}</div>
            ${distLine}
            <div class="camping-actions" style="display: flex; margin: 8px -15px -15px -15px; border-top: 1px solid #eee;">
                <a href="#" class="action-btn btn-route" style="flex: 1; text-align: center; padding: 6px 0; color: #c0392b; text-decoration: none; font-weight: bold; font-size: 14px; border-right: 1px solid #eee;" onclick="window.openNavHelper(${lat}, ${lng}, '${safeName}'); return false;"><i class="fa-solid fa-route"></i> ROUTE</a>
                <a href="#" class="action-btn btn-info" style="flex: 1; text-align: center; padding: 6px 0; color: #008AD3; text-decoration: none; font-weight: bold; font-size: 14px;" onclick="window.showSVRDetailPage('${obj.id}', 'map'); return false;"><i class="fa-solid fa-circle-info"></i> INFO</a>
            </div>
        </div>
    </div>`;

    if (window.isLandscapeFloat && window.isLandscapeFloat()) {
        marker.on('click', function () { selectCampingLandscape(marker, obj); });
    } else if (isDesktopView()) {
        marker.bindPopup(popup);
    } else {
        marker.on('click', function () { selectCampingOnMobile(marker, obj, { fromMarkerTap: true }); });
    }
    return marker;
}

// === MARKER-TAP OP MOBIEL (fase 5) ===
// Het originele pinnetje blijft het standaard Leaflet-icoon. De herkenning is
// een losse, niet-interactieve marker op dezelfde positie met een gele pin
// (inline SVG, zelfde geometrie als het standaardpinnetje). Zo blijft een
// geselecteerde camping zichtbaar ook als de originele marker in een cluster
// zit, en hoeft er geen setIcon op de originele marker te gebeuren.
let selectedCampingMarker = null;
let selectedCampingPin = null;

// Alleen de gele pin zelf; de achtergrond/border van .leaflet-div-icon wordt
// door .svr-yellow-pin in local_style.css uitgeschakeld. De SVG staat inline
// in de html van de divIcon, zodat er geen extra asset of precache nodig is.
function campingYellowPinIcon() {
    return L.divIcon({
        className: 'svr-yellow-pin',
        html: '<div style="width:25px;height:41px;background:transparent;border:none;line-height:0;pointer-events:none;">' +
              '<svg width="25" height="41" viewBox="0 0 25 41" xmlns="http://www.w3.org/2000/svg" style="display:block;filter:drop-shadow(1px 2px 1.5px rgba(0,0,0,0.35));">' +
              '<path d="M12.5 0.8C19.5 0.8 24.2 5.9 24.2 12.4C24.2 21.8 12.5 40.2 12.5 40.2C12.5 40.2 0.8 21.8 0.8 12.4C0.8 5.9 5.5 0.8 12.5 0.8Z" fill="#FDCC01" stroke="#005B99" stroke-width="1.4" stroke-linejoin="round"/>' +
              '<circle cx="12.5" cy="12.4" r="5.2" fill="#ffffff"/>' +
              '</svg></div>',
        iconSize: [25, 41],
        iconAnchor: [12, 41]
    });
}

window.clearSelectedCamping = function () {
    if (selectedCampingPin) {
        top10Layer.removeLayer(selectedCampingPin);
        selectedCampingPin = null;
    }
    selectedCampingMarker = null;
    const card = document.querySelector('#sheet-list .sheet-item-active');
    if (card) card.classList.remove('sheet-item-active');
    const lfCard = document.querySelector('#resultsList .sheet-item-active');
    if (lfCard) lfCard.classList.remove('sheet-item-active');
};

function sheetHalfHeightPx() {
    const raw = getComputedStyle(document.documentElement)
        .getPropertyValue('--sheet-half').trim();
    const n = parseFloat(raw);
    return isNaN(n) ? 176 : n;
}

function setSelectedCamping(marker) {
    window.clearSelectedCamping();
    selectedCampingMarker = marker;
    // Hoge zIndexOffset: Leaflet stapelt markers op scherm-y + deze offset,
    // dus met 10000 (meer dan elke scherm-y) ligt de gele pin altijd
    // volledig boven alle andere markers, ook clusters en de centrum-pin
    // (offset 2000). Bewuste omkering van de eerdere kleine offset van 1.
    selectedCampingPin = L.marker(marker.getLatLng(), {
        icon: campingYellowPinIcon(),
        interactive: false,
        keyboard: false,
        zIndexOffset: 10000
    });
    top10Layer.addLayer(selectedCampingPin);

    const sheetList = document.getElementById('sheet-list');
    let selectedCard = null;
    if (sheetList) {
        selectedCard = sheetList.querySelector('.camping-card[data-camping-id="' + marker.objId + '"]');
        if (selectedCard) selectedCard.classList.add('sheet-item-active');
    }
    if (window.isLandscapeFloat && window.isLandscapeFloat()) {
        const rl = document.getElementById('resultsList');
        if (rl) {
            const lf = rl.querySelector('.camping-card[data-camping-id="' + marker.objId + '"]');
            if (lf) { lf.classList.add('sheet-item-active'); if (!selectedCard) selectedCard = lf; }
        }
    }
    return selectedCard;
}

function findMarkerById(objectId) {
    let found = null;
    markerCluster.eachLayer(function (m) { if (m.objId === objectId) found = m; });
    if (!found) top10Layer.eachLayer(function (m) { if (m.objId === objectId) found = m; });
    return found;
}

window.selectFirstCampingInSheet = function () {
    if (isDesktopView()) return false;
    const sheetList = document.getElementById('sheet-list');
    if (!sheetList) return false;
    const firstCard = sheetList.querySelector('.camping-card');
    if (!firstCard) return false;
    const marker = findMarkerById(firstCard.getAttribute('data-camping-id'));
    if (!marker) return false;
    const card = setSelectedCamping(marker);
    if (card && window.mobileSheet && window.mobileSheet.fitHalfToCard) {
        window.mobileSheet.fitHalfToCard(card);
    }
    return true;
};

function landscapeViewportTop() {
    var hdr = document.querySelector('.svr-header');
    var top = 0;
    if (hdr) top = Math.max(top, hdr.getBoundingClientRect().bottom);
    var listEl = document.getElementById('list-container');
    if (listEl) top = Math.max(top, listEl.getBoundingClientRect().top);
    return top;
}

function landscapeFullyVisible(card) {
    if (!card) return false;
    var listEl = document.getElementById('list-container');
    if (!listEl) return false;
    var lr = listEl.getBoundingClientRect();
    var r = card.getBoundingClientRect();
    var vTop = Math.max(lr.top + 12, landscapeViewportTop());
    var vBottom = Math.min(lr.bottom - 12, window.innerHeight || lr.bottom);
    return r.top >= vTop - 1 && r.bottom <= vBottom + 1;
}

function scrollLandscapeCardIntoView(card) {
    var listEl = document.getElementById('list-container');
    if (!card || !listEl) return;
    var maxScroll = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
    var cards = listEl.querySelectorAll('#resultsList .camping-card');
    var idx = -1;
    for (var i = 0; i < cards.length; i++) { if (cards[i] === card) { idx = i; break; } }
    var lr = listEl.getBoundingClientRect();
    var vr = card.getBoundingClientRect();
    var hdrBottom = landscapeViewportTop();
    var gap = Math.max(12, hdrBottom - lr.top + 12);
    if (idx >= 0 && idx < cards.length) {
        var elTop = listEl.scrollTop + (vr.top - lr.top) - gap;
        if (!isFinite(elTop) || elTop < 0) elTop = 0;
        if (maxScroll > 0 && elTop > maxScroll) elTop = maxScroll;
        listEl.scrollTop = elTop;
        return;
    }
    var target = Math.round(listEl.scrollTop + (vr.top - lr.top) - gap);
    if (target < 0 || !isFinite(target)) target = 0;
    if (maxScroll > 0 && target > maxScroll) target = maxScroll;
    listEl.scrollTop = target;
}

function selectCampingLandscape(marker, obj) {
    if (!window.isLandscapeFloat || !window.isLandscapeFloat() || !marker) return;
    var id = marker.objId;
    window.__lfKeepColumnScroll = true;
    try { if (window.mobileDetailFloat && window.mobileDetailFloat.isOpen() && window.mobileDetailFloat.getId() !== id) window.mobileDetailFloat.close({ silentHistory: false }); } catch (e) {}
    var listEl = document.getElementById('list-container');
    var card = document.querySelector('#resultsList .camping-card[data-camping-id="' + id + '"]');
    window.__lfScrollingToCard = true;
    setSelectedCamping(marker);
    if (card && listEl) {
        scrollLandscapeCardIntoView(card);
    }
    landscapePanInside(marker.getLatLng(), { animate: true });
    setTimeout(function () { window.__lfScrollingToCard = false; }, 500);
}

function activateLandscapeCard(card, opts) {
    if (!card || !window.isLandscapeFloat || !window.isLandscapeFloat()) return;
    var objectId = card.getAttribute('data-camping-id');
    if (!objectId) return;
    if (!landscapeFullyVisible(card)) return;
    if (selectedCampingMarker && selectedCampingMarker.objId === objectId) {
        card.classList.add('sheet-item-active');
        return;
    }
    var marker = findMarkerById(objectId);
    if (!marker) {
        window.clearSelectedCamping();
        card.classList.add('sheet-item-active');
        return;
    }
    setSelectedCamping(marker);
    if (!opts || !opts.noPan) landscapePanInside(marker.getLatLng(), { animate: true });
}

function initLandscapeColumn() {
    var listEl = document.getElementById('list-container');
    if (!listEl || listEl.dataset.lfInit) return;
    listEl.dataset.lfInit = '1';
    var settleTimer = 0;
    var _lfHdrObs = null;
    var _lfHdrStable = null;
    var _lfHdrTimer = 0;
    function lfStableHeaderBottom() {
        var hdr = document.querySelector('.svr-header');
        if (!hdr) return null;
        return Math.round(hdr.getBoundingClientRect().bottom);
    }
    function lfResetDocScroll() {
        try {
            if (document.documentElement.scrollTop !== 0) document.documentElement.scrollTop = 0;
            if (document.body && document.body.scrollTop !== 0) document.body.scrollTop = 0;
            if (window.scrollY) window.scrollTo(0, 0);
        } catch (e) {}
    }
    function lfEffectiveTop() {
        // Zichtbare bovengrens van de inhoud in viewport-coördinaten:
        // de onderkant van de header (die meeschuift met de pagina),
        // maar nooit hoger dan de bovenrand van de lijst zelf + padding.
        var lr = listEl.getBoundingClientRect();
        var hdr = document.querySelector('.svr-header');
        var hb = hdr ? hdr.getBoundingClientRect().bottom : 0;
        return { lr: lr, vTop: Math.max(lr.top + 12, hb) };
    }
    function lfSyncColumnToHeaderStable() {
        if (!window.isLandscapeFloat || !window.isLandscapeFloat()) return;
        var stable = _lfHdrStable;
        if (stable === null) return;
        clearTimeout(_lfHdrTimer);
        _lfHdrTimer = setTimeout(function () {
            if (!window.isLandscapeFloat || !window.isLandscapeFloat()) return;
            lfResetDocScroll();
            var now = lfStableHeaderBottom();
            if (now === null || now !== stable) return;
            var eff = lfEffectiveTop();
            var lr = eff.lr;
            var vTop = eff.vTop;
            var cards = listEl.querySelectorAll('#resultsList .camping-card');
            if (!cards.length) return;
            var active = listEl.querySelector('#resultsList .sheet-item-active');
            var targetCard = active;
            if (!targetCard) {
                for (var i = 0; i < cards.length; i++) {
                    var r0 = cards[i].getBoundingClientRect();
                    if (r0.top >= vTop - 8 && r0.bottom <= lr.bottom - 4) { targetCard = cards[i]; break; }
                }
            }
            if (!targetCard) return;
            var tr = targetCard.getBoundingClientRect();
            var d = tr.top - vTop;
            if (Math.abs(d) <= 2) return;
            var newScroll = listEl.scrollTop + d;
            var maxScroll = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
            if (newScroll < 0) newScroll = 0;
            if (maxScroll > 0 && newScroll > maxScroll) newScroll = maxScroll;
            listEl.scrollTop = newScroll;
        }, 120);
    }
    function lfInitHeaderSync() {
        if (_lfHdrObs) return;
        var hdr = document.querySelector('.svr-header');
        if (!hdr || typeof ResizeObserver === 'undefined') return;
        _lfHdrObs = new ResizeObserver(function () {
            var cur = lfStableHeaderBottom();
            _lfHdrStable = cur;
            lfSyncColumnToHeaderStable();
        });
        _lfHdrObs.observe(hdr);
        _lfHdrStable = lfStableHeaderBottom();
    }
    lfInitHeaderSync();
    function topCard() {
        if (!window.isLandscapeFloat || !window.isLandscapeFloat()) return null;
        var cards = listEl.querySelectorAll('#resultsList .camping-card');
        if (!cards.length) return null;
        var vTop = Math.max(listEl.getBoundingClientRect().top + 12, landscapeViewportTop());
        var vBottom = Math.min(listEl.getBoundingClientRect().bottom - 12, window.innerHeight || 0);
        var best = null;
        for (var i = 0; i < cards.length; i++) {
            var r = cards[i].getBoundingClientRect();
            if (r.top >= vTop - 8 && r.bottom <= vBottom + 8) { best = cards[i]; break; }
            if (r.bottom > vTop + 8 && (!best || r.top < best.getBoundingClientRect().top)) best = cards[i];
        }
        if (best && landscapeFullyVisible(best)) return best;
        if (best) {
            for (var j = 0; j < cards.length; j++) {
                if (landscapeFullyVisible(cards[j])) return cards[j];
            }
        }
        return null;
    }
    function onSettled() {
        if (window.__lfScrollingToCard) return;
        var card = topCard();
        if (card) activateLandscapeCard(card);
    }
    listEl.addEventListener('scroll', function () {
        if (!window.isLandscapeFloat || !window.isLandscapeFloat()) return;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(onSettled, 180);
    }, { passive: true });
    if ('onscrollend' in window) {
        listEl.addEventListener('scrollend', function () {
            clearTimeout(settleTimer);
            settleTimer = setTimeout(onSettled, 30);
        });
    }
    listEl.addEventListener('click', function (e) {
        if (!window.isLandscapeFloat || !window.isLandscapeFloat()) return;
        var card = e.target.closest ? e.target.closest('#resultsList .camping-card') : null;
        if (!card) return;
        var id = card.getAttribute('data-camping-id');
        if (!id) return;
        function detailIdNow() { try { return (window.mobileDetailFloat && window.mobileDetailFloat.isOpen()) ? window.mobileDetailFloat.getId() : null; } catch (e) { return null; } }
        function closeOpenDetail() {
            var did = detailIdNow();
            if (did) { window.__lfKeepColumnScroll = true; try { window.mobileDetailFloat.close({ silentHistory: false }); } catch (e) {} return did; }
            return null;
        }
        if (e.target.closest && e.target.closest('.camping-actions')) return;
        var nameLink = e.target.closest ? e.target.closest('.camping-name-link') : null;
        if (nameLink) return;
        if (detailIdNow() === id) { closeOpenDetail(); return; }
        if (card.classList.contains('sheet-item-active')) {
            if (detailIdNow()) closeOpenDetail();
            if (typeof window.showSVRDetailPage === 'function') window.showSVRDetailPage(id, 'list');
            return;
        }
        closeOpenDetail();
        activateLandscapeCard(card);
    });
    window.addEventListener('resize', function () {
        if (!listEl.dataset.lfInit) return;
        lfResetDocScroll();
        _lfHdrStable = lfStableHeaderBottom();
        lfSyncColumnToHeaderStable();
    });
    lfResetDocScroll();
}
try { initLandscapeColumn(); } catch (e) {}

window.syncMobileSelectionForCard = function (card) {
    if (isDesktopView() || !card) return;
    const objectId = card.getAttribute('data-camping-id');
    if (selectedCampingMarker && selectedCampingMarker.objId === objectId) {
        card.classList.add('sheet-item-active');
        if (window.mobileSheet && window.mobileSheet.fitHalfToCard) {
            window.mobileSheet.fitHalfToCard(card);
        }
        return;
    }
    const marker = findMarkerById(objectId);
    if (!marker) {
        window.clearSelectedCamping();
        card.classList.add('sheet-item-active');
        return;
    }
    window.__pagingPanGuard = true;
    const selectedCard = setSelectedCamping(marker);
    if (selectedCard && window.mobileSheet && window.mobileSheet.fitHalfToCard) {
        window.mobileSheet.fitHalfToCard(selectedCard);
    }
    window.requestAnimationFrame(function () {
        map.panInside(marker.getLatLng(), {
            paddingBottomRight: [0, sheetHalfHeightPx() + 12],
            animate: true
        });
        setTimeout(function () { window.__pagingPanGuard = false; }, 800);
    });
};

function selectCampingOnMobile(marker, obj, optsIn) {
    if (isDesktopView() || !window.mobileSheet) return;
    var opts = optsIn || {};
    var fromMarkerTap = !!opts.fromMarkerTap;
// Nogmaals tikken op dezelfde marker heft de selectie weer op: de gele pin
    // verdwijnt, het kaartje in de lijst licht niet meer op en het sheet gaat
    // terug naar de balk: de balk is de laagste stand en moet altijd zichtbaar
    // blijven, want hij toont het aantal campings. (Grotere anchorY
    // verplaatst het element omhoog, dus "iets lager" betekent een kleinere
    // anchorY.)
    if (selectedCampingMarker === marker) {
        try { if (window.mobileSheet && window.mobileSheet._cancelMarkerSlide) window.mobileSheet._cancelMarkerSlide(true); } catch (e) {}
        try { if (window.mobileSheet && window.mobileSheet._clearMarkerSlideFlags) window.mobileSheet._clearMarkerSlideFlags(); } catch (e) {}
        try { console.log('[markerSlide] already-active tap -> peek'); } catch (e) {}
        window.clearSelectedCamping();
        window.mobileSheet.open('peek');
        return;
    }

    // New marker tap while slide active -> cancel immediately so new action takes precedence
    try { if (window.mobileSheet && window.mobileSheet._cancelMarkerSlide) window.mobileSheet._cancelMarkerSlide(true); } catch (e) {}
    try { if (fromMarkerTap && window.mobileSheet && window.mobileSheet._cancelHint) window.mobileSheet._cancelHint(); } catch (e) {}

    var selectedCard = setSelectedCamping(marker);
    var sheetList = document.getElementById('sheet-list');

    // De titel blijft het aantal campings: het sheet toont de lijsttegel van de
    // aangeraakte camping, niet de naam in de balk.
    // Eerst de hoogte van de tussenstand op de hoogte van dat ene kaartje
    // afstemmen, anders blijft er een stuk van de volgende tegel onder staan.
    if (selectedCard && window.mobileSheet.fitHalfToCard) {
        window.mobileSheet.fitHalfToCard(selectedCard);
    }
    if (selectedCard && fromMarkerTap) {
        try { window.mobileSheet._setPendingMarkerSlide && window.mobileSheet._setPendingMarkerSlide(selectedCard, true); } catch (e) {}
        // Clear any stale suppression if not from tap – but this path IS from tap, so we keep flag via pending
    } else if (selectedCard) {
        try { window.mobileSheet._clearMarkerSlideFlags && window.mobileSheet._clearMarkerSlideFlags(); } catch (e) {}
    }
    window.mobileSheet.open('half');

    // Het scrollen gebeurt zodra het sheet op zijn stand staat; dán is de hoogte
    // van het scrollgebied bekend en kan het kaartje exact tegen de header.
    // Bij fromMarkerTap: horizontal slide handled via pending mechanism in applySnapSideEffects,
    // vertical align only as fallback when no horizontal slide (e.g. list vertical in vol)
    if (selectedCard && sheetList && !fromMarkerTap) {
        window.setTimeout(function () {
            try { if (window.mobileSheet) window.mobileSheet.alignCardToTop(selectedCard); } catch (e) {}
        }, 360);
    }

    // De kaart schuift zodat de marker netjes midden in het stuk kaart boven
    // het sheet komt te staan. paddingBottomRight is precies de hoogte van
    // het half openstaande sheet.
    window.requestAnimationFrame(function () {
        map.panInside(marker.getLatLng(), {
            paddingBottomRight: [0, sheetHalfHeightPx() + 12],
            animate: true
        });
    });
}

// Zoekt de marker van een camping op en richt de kaart erop. Met
// opts.mobileSelect wordt de marker op mobiel geselecteerd i.p.v. een popup
// geopend (die bestaat daar niet): het sheet gaat dan naar de tussenstand met
// de tegel van die camping, de marker krijgt de gele pin en de kaart schuift.
window.focusOnMarker = function(lat, lng, objectId, targetZoom = 16, opts = {}) {
    const isDesktop = isDesktopView();
    const mobileSelect = !isDesktop && !!opts.mobileSelect;
    // Bij mobileSelect geen state-switch: die zou het sheet eerst dichtklappen,
    // terwijl het daarop direct weer in de tussenstand gaat (selectCampingOnMobile).
    if (!isDesktop && !mobileSelect) {
        applyState({ view: 'map' });
    }
    // Op desktop: kaart is altijd zichtbaar, geen state-switch nodig
    const targetLatLng = L.latLng(lat, lng);
    window.skipFitBounds = true;

    // Find the marker by ID - check both layers
    let foundMarker = null;
    let markerLayer = null; // Track which layer the marker belongs to

    markerCluster.eachLayer(m => {
        if (m.objId === objectId) {
            foundMarker = m;
            markerLayer = 'cluster';
        }
    });
    if (!foundMarker) {
        top10Layer.eachLayer(m => {
            if (m.objId === objectId) {
                foundMarker = m;
                markerLayer = 'top10';
            }
        });
    }

    const openPopupAfterAnimation = () => {
        // Wait for map animation to complete before opening popup
        setTimeout(() => {
            if (!foundMarker) return;
            if (mobileSelect) {
                selectCampingOnMobile(foundMarker, foundMarker.camping || null);
            } else {
                foundMarker.openPopup();
            }
        }, 300);
    };

    if (foundMarker) {
        if (markerLayer === 'cluster') {
            // Marker is in cluster - zoomToShowLayer handles everything
            // It will zoom/pan to show the marker and expand clusters if needed
            markerCluster.zoomToShowLayer(foundMarker, () => {
                // Callback after cluster animation completes - just open popup
                openPopupAfterAnimation();
            });
        } else {
            // Marker is in top10Layer (already visible, not clustered)
            // Pan to location with specified zoom, then open popup
            // Bij mobileSelect niet inzoomen: selectCampingOnMobile schuift de
            // kaart zelf (panInside) zodat de marker boven het openstaande sheet
            // uitkomt. Alleen als de marker echt buiten beeld ligt is een
            // setView nodig, want panInside kan dan alleen naar de rand schuiven.
            if (mobileSelect && map.getBounds().pad(-0.05).contains(targetLatLng)) {
                openPopupAfterAnimation();
            } else {
                landscapeSetView(targetLatLng, targetZoom, { animate: true });
                openPopupAfterAnimation();
            }
        }
    } else {
        // Marker niet op de kaart: de camping + dichtstbijzijnde buren als markers
        // toevoegen (zonder de resultatenlijst te vervangen) zodat de marker-met-popup
        // tóch getoond kan worden. Dit treedt o.a. op wanneer een gekozen favoriet
        // buiten het huidige zoekvenster ligt — na een campingnaam-zoekopdracht staan
        // er maar een handjevol markers op de kaart, na een plaatsnaam-zoekopdracht
        // alle campings. Via Kaart/Info in de favorietenlijst wordt de popup nu ook
        // in het eerste geval geopend.
        const camping = (window.staticCampsites || []).find(o => o && o.id === objectId && o.geometry && o.geometry.coordinates);
        if (camping) {
            const neighbors = nearestCampingsAround(camping.geometry.coordinates[1], camping.geometry.coordinates[0], 10);
            const added = [];
            window.suppressDistance = true;
            window.suppressSearchMarker = true;
            neighbors.forEach(c => {
                const m = buildCampingMarker(c);
                if (!m) return;
                if (c.id === objectId) {
                    foundMarker = m;
                    markerLayer = 'top10';
                    top10Layer.addLayer(m);
                } else {
                    added.push(m);
                }
            });
            window.suppressDistance = false;
            window.suppressSearchMarker = false;
            if (added.length) markerCluster.addLayers(added);
        }
        if (foundMarker && markerLayer === 'top10') {
            landscapeSetView(targetLatLng, targetZoom, { animate: true });
            openPopupAfterAnimation();
        } else {
            // Marker not found - just pan to coordinates
            landscapeSetView(targetLatLng, targetZoom);
        }
    }

    // Lock fitBounds for a bit longer to ensure stability
    setTimeout(() => { window.skipFitBounds = false; }, 4000);
};

function applyShowThumbnailsClassAtBoot() {
    if (showThumbnailsEnabled()) {
        document.body.classList.add('show-thumbnails');
        document.documentElement.classList.add('show-thumbnails');
    }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyShowThumbnailsClassAtBoot);
else applyShowThumbnailsClassAtBoot();

function showThumbnailsEnabled() {
    try { return localStorage.getItem('svrc_show_thumbnails') === '1'; } catch (e) { return false; }
}

function setShowThumbnails(on) {
    try { localStorage.setItem('svrc_show_thumbnails', on ? '1' : '0'); } catch (e) { /* lokaal opslaan niet beschikbaar */ }
    document.body.classList.toggle('show-thumbnails', !!on);
    document.documentElement.classList.toggle('show-thumbnails', !!on);
}

function thumbUrlFromFirstImage(firstImage) {
    if (!firstImage || !String(firstImage).startsWith('/api/images/')) return '';
    return window.API_BASE + firstImage.split('?')[0] + '?size=thumb';
}

function buildCampingCard(obj, isFavFn) {
    const p = obj.properties, g = obj.geometry;
    const lat = g.coordinates[1], lng = g.coordinates[0];
    const safeName = btoa(unescape(encodeURIComponent(p.name)));
    const thumbUrl = thumbUrlFromFirstImage(p.first_image || (Array.isArray(p.images) ? p.images[0] : ''));
    const thumbHtml = `<span class="card-thumb">${thumbUrl ? `<img src="${thumbUrl}" alt="" loading="lazy" decoding="async" onload="this.classList.add('is-loaded')" onerror="this.remove()">` : `<img src="icons/logo-svr-DolVLS-h.svg" alt="" class="card-thumb-logo">`}</span>`;
    // renderResults geeft een gecachede check mee (favorieten één keer
    // lezen i.p.v. per tegel); zonder die check valt-ie terug op de
    // gewone (duurdere) isSVRFavorite.
    const isFav = isFavFn ? isFavFn(obj.id) : window.isSVRFavorite(obj.id);
    const distDisplay = window.suppressDistance && currentUserLatLng
        ? (calculateDistance(currentUserLatLng.lat, currentUserLatLng.lng, lat, lng) / 1000).toFixed(1)
        : (obj.distM / 1000).toFixed(1);
    return `<div class="camping-card" data-camping-id="${obj.id}"><span class="svr-top-caret" aria-hidden="true"></span>
            <div class="card-body${thumbUrl ? ' has-thumb' : ''}">
                ${thumbHtml}
                <h3 class="camping-name-link" onclick="window.showSVRDetailPage('${obj.id}', 'list'); return false;">${p.name}</h3>
                <div class="card-meta"><span class="card-location"><i class="fa-solid fa-map-pin"></i> ${p.city}</span>${window.suppressDistance && !currentUserLatLng ? '' : `<span class="card-distance"><i class="fa-solid fa-map-pin"></i> ${distDisplay.replace('.', ',')} km</span>`}</div>
            </div>
            <div class="camping-actions">
                <a href="#" class="action-btn btn-bewaar${isFav ? ' is-favorite' : ''}" data-favorite-id="${obj.id}" aria-pressed="${isFav}" title="Favoriet" onclick="window.toggleSVRFavorite('${obj.id}'); return false;"><i class="${isFav ? 'fa-solid' : 'fa-regular'} fa-heart"></i> FAVORIET</a>
                <a href="#" class="action-btn btn-route" onclick="window.openNavHelper(${lat}, ${lng}, '${safeName}'); return false;"><i class="fa-solid fa-route"></i> ROUTE</a>
                <a href="#" class="action-btn btn-info" onclick="window.showSVRDetailPage('${obj.id}', 'list'); return false;"><i class="fa-solid fa-circle-info"></i> INFO</a>
            </div>
        </div>`;
}

// Stralen (km) waarmee de balk beoordeelt hoeveel campings er werkelijk in
// de buurt van de zoekplek liggen, en het minimum aantal waarmee een straal
// "goed genoeg" is. De lijst en de kaart blijven álle resultaten tonen; dit
// is alleen de tekst in de balk, zodat het aantal niet meer over 500 km
// verspreid hoeft te gaan.
const RELEVANCE_RADII_KM = [15, 25, 50, 100];
const RELEVANCE_MIN_PER_RADIUS = 5;

function relevantCampingLabel(objects, cLat, cLng, placeName) {
    const total = objects.length;
    if (total === 0) return 'Geen campings';
    if (total === 1) return '1 camping';
    const suffix = placeName ? ' van ' + placeName : '';

    const distances = [];
    for (const o of objects) {
        const c = o && o.geometry && o.geometry.coordinates;
        if (c) distances.push(calculateDistance(cLat, cLng, c[1], c[0]) / 1000);
    }
    if (!distances.length) return total + ' campings';

    const countWithin = (km) => {
        let n = 0;
        for (const d of distances) if (d <= km) n++;
        return n;
    };

    for (const km of RELEVANCE_RADII_KM) {
        const n = countWithin(km);
        if (n >= RELEVANCE_MIN_PER_RADIUS) {
            return n + (n === 1 ? ' camping' : ' campings') + ' binnen ' + km + ' km' + suffix;
        }
    }

    // Niets gevonden binnen de grootste straal: dat is relevante informatie,
    // want de lijst toont verderop wél campings.
    const lastKm = RELEVANCE_RADII_KM[RELEVANCE_RADII_KM.length - 1];
    const lastCount = countWithin(lastKm);
    if (lastCount === 0) return 'Geen campings binnen ' + lastKm + ' km' + suffix;
    return lastCount + ' campings binnen ' + lastKm + ' km' + suffix;
}

function renderResults(objects, cLat, cLng, opts) {
    // Stopt de in-stukken-bouw van een vorige aanroep (zie onderaan).
    window.__renderResultsId = (window.__renderResultsId || 0) + 1;
    window.clearSelectedCamping();
    markerCluster.clearLayers(); top10Layer.clearLayers(); $('#resultsList').empty();
    const sheetList = document.getElementById('sheet-list');
    if (sheetList) sheetList.innerHTML = '';
    const favOverrideId = opts && opts.favSelectId ? String(opts.favSelectId) : null;

    // Mobiel: het sheet toont dezelfde kaartjes; desktop houdt #list-container.
    const isMobileSheet = !isDesktopView() && !!sheetList;
    let shownCount = 0;
    const shown = [];

    if (objects.length === 0) {
        const emptyHtml = '<div style="padding:20px;text-align:center;">Geen campings gevonden.</div>';
        $('#resultsList').append(emptyHtml);
        if (sheetList) sheetList.innerHTML = emptyHtml;
        if (window.mobileSheet) {
            window.mobileSheet.setTitle('Geen campings');
            // Ook bij een leeg resultaat moet de melding zichtbaar zijn,
            // anders lijkt het alsof er niets gebeurde. En ook hier gaat een
            // nieuwe zoekopdracht terug naar de balk.
            if (!document.body.classList.contains('panel-open')) {
                window.mobileSheet.open('peek');
            }
        }
        return;
    }
    // Landfilter zonder plaatszoekopdracht: de resultaten zijn het hele
    // land (de API negeert lat/lng/radius zodra country meekomt), dus de
    // kaart hoort het land te tonen i.p.v. een zoom tussen zoekcentrum en
    // de eerste tien resultaten, en de balk hoort het land te noemen i.p.v.
    // een straalbereik rond een centrum dat er niet toe doet.
    //
    // De bounds voor de kaartfit worden apart en volledig vooruit berekend
    // (alleen coördinaten, geen markers): de eerste-put-bounds (zoekcentrum
    // + de getoonde campings onder rauwe index 0..9) en, bij een landfilter,
    // de land-bounds over alle getoonde campings. Vóórheen vulde de
    // synchrone loop `bounds` tijdens het bouwen van markers/tegel; nu de
    // rest in stukken gebouwd wordt, mag de fit niet meer van een nog
    // onvolledig bounds-object uitgaan (en mag de latere bouw het
    // fit-object niet meer verlengen).
    const bounds = L.latLngBounds([cLat, cLng]);
    for (let i = 0; i < objects.length && i < 10; i++) {
        const o = objects[i];
        if (o && o.geometry && o.properties &&
            (o.properties.type_camping === undefined ? -1 : o.properties.type_camping) !== 3) {
            bounds.extend([o.geometry.coordinates[1], o.geometry.coordinates[0]]);
        }
    }

    // De eerste tegel die getoond wordt (de eerste die niet door de filters
    // wordt overgeslagen) wordt meteen gebouwd en geselecteerd, zodat het
    // sheet op mobiel direct met die tegel kan openen. De rest van de lijst
    // volgt daarna in stukken (zie onderaan deze functie): de hele
    // lijst synchroon bouwen blokkeerde de eerste paint van die tegel.
    let firstShown = -1;
    for (let i = 0; i < objects.length; i++) {
        const o = objects[i];
        if (o && o.geometry && o.properties &&
            (o.properties.type_camping === undefined ? -1 : o.properties.type_camping) !== 3) {
            firstShown = i;
            break;
        }
    }

    // Favorieten één keer lezen i.p.v. per tegel (was: een localStorage-parse
    // + includes per buildCampingCard, ~889× in deze loop).
    const favIds = (typeof getFavoriteIds === 'function') ? getFavoriteIds() : [];
    const isFavCached = (id) => favIds.includes(id);

    // Eén camping verwerken: marker + tegel in beide lijsten. `index` is de
    // positie in `objects` (de top-10-markers gaan naar top10Layer; let wel
    // op: dat telt een overgeslagen (type 3) camping mee als één van de
    // eerste tien, zoals voorheen).
    function addOne(index) {
        const obj = objects[index];
        const p = obj.properties, g = obj.geometry; if (!g) return false;
        const typeCamping = p.type_camping !== undefined ? p.type_camping : -1;
        if (typeCamping === 3) return false;

        shownCount++;
        shown.push(obj);

        const marker = buildCampingMarker(obj);
        if (index < 10) top10Layer.addLayer(marker); else markerCluster.addLayer(marker);

        const card = buildCampingCard(obj, isFavCached);
        resultsCardHtml += card;
        if (sheetList) sheetCardHtml += card;
        return true;
    }

    // De HTML van de tegels wordt per stuk verzameld en in één keer ingevoegd
    // (vóórheen deed insertAdjacentHTML per tegel een layout-flush per kaart).
    let resultsCardHtml = '';
    let sheetCardHtml = '';

    function flushCards() {
        if (resultsCardHtml) { $('#resultsList').append(resultsCardHtml); resultsCardHtml = ''; }
        if (sheetCardHtml && sheetList) { sheetList.insertAdjacentHTML('beforeend', sheetCardHtml); sheetCardHtml = ''; }
    }

    if (firstShown >= 0) {
        addOne(firstShown);
        flushCards();
    }

    // Titel en bounds hebben de volledige gefilterde lijst nodig: die wordt
    // hier apart verzameld (alleen objecten, geen markers/tegels) zodat de
    // titel meteen klopt. Vóór v1.7.104 werd `shown` synchroon volledig
    // gevuld en kon relevantCampingLabel(shown) meteen de straal tellen;
    // sinds de in-stukken-bouw heeft `shown` hier nog maar 1 element, dus
    // die route raakte altijd `total===1 -> '1 camping'`. Daarom hier een
    // volledige lijst voor alle titel-varianten.
    const hasCountries = !!(opts && opts.countries && opts.countries.length);
    let landTitleShown = null;
    let allValidForTitle = null;
    // Eén keer de gefilterde lijst bouwen (type 3 overslaan) voor titel/bounds.
    {
        const tmp = [];
        for (let i = 0; i < objects.length; i++) {
            const o = objects[i];
            if (o && o.geometry && o.properties &&
                (o.properties.type_camping === undefined ? -1 : o.properties.type_camping) !== 3) {
                tmp.push(o);
            }
        }
        allValidForTitle = tmp;
        if (hasCountries) landTitleShown = tmp;
    }

    if (window.mobileSheet) {
        const plainLabel = allValidForTitle.length === 0 ? 'Geen campings' : 'Alle campings';
        const countryList = (opts && opts.countries) ? opts.countries : [];
        const countryNames = countryList.length <= 1 ? countryList.join('') :
            countryList.slice(0, -1).join(', ') + ' en ' + countryList[countryList.length - 1];
        const countryLabel = allValidForTitle.length === 0 ? 'Geen campings' :
            allValidForTitle.length + (allValidForTitle.length === 1 ? ' camping in ' : ' campings in ') + countryNames;
        window.mobileSheet.setTitle(
            countryList.length ? countryLabel :
            opts && opts.showRelevance ? relevantCampingLabel(allValidForTitle, cLat, cLng, opts.placeName) : plainLabel
        );
        if (shownCount > 0 && !document.body.classList.contains('panel-open')) {
            if (window.isLandscapeFloat && window.isLandscapeFloat()) {
                var lfFirst = document.querySelector('#resultsList .camping-card');
                var lfEl = document.getElementById('list-container');
                if (lfEl) lfEl.scrollTop = 0;
                if (lfFirst) activateLandscapeCard(lfFirst, { noPan: true });
            } else if (!isDesktopView()) {
                if (favOverrideId) {
                    // Favoriet-KAART flow: selecteer expliciet de favoriet ipv de eerste tegel.
                    // renderResults zelf doet hier geen pin; selectFavAfterRender in openFavoriteMap
                    // regelt geel pinnen + fit + pan na de chunk-bouw.
                    try {
                        var favCard = sheetList ? sheetList.querySelector('.camping-card[data-camping-id="'+favOverrideId+'"]') : null;
                        if (favCard) favCard.classList.add('sheet-item-active');
                    } catch(e){}
                } else if (typeof window.selectFirstCampingInSheet === 'function') {
                    window.selectFirstCampingInSheet();
                }
            }
            // Forceer een reflow zodat de eerste tegel nu zichtbaar is vóór
            // de in-stukken-bouw hieronder de hoofdthread weer bezighoudt.
            document.body.getBoundingClientRect();
            window.mobileSheet.open('half');
        }
    }

    const finalBounds = (hasCountries && landTitleShown && landTitleShown.length > 0)
        ? L.latLngBounds(landTitleShown.map(o => [o.geometry.coordinates[1], o.geometry.coordinates[0]]))
        : bounds;

    // Store bounds for later use
    window.lastMapBounds = finalBounds;

    // Alleen fitten als de kaart zichtbaar is en we niet op een marker focussen.
    // Op mobiel blijft de kaart altijd zichtbaar, dus ook bij sheet open.
    if ((!isListView || !isDesktopView()) && !window.skipFitBounds) {
        map.fitBounds(finalBounds, landscapeFitOptions());
    }

    // De rest van de lijst in stukken bouwen, zodat het sheet met de eerste
    // tegel al open en zichtbaar is terwijl de markers/tegels laden. Een
    // nieuwe render tussendoor (zoeken/filteren) stopt deze bouw via het
    // renderId; een rotatie naar desktop toe blijft de desktop-lijst gewoon
    // aanvullen (de tegel-HTML gaat altijd naar #resultsList).
    if (firstShown >= 0 && objects.length > firstShown + 1) {
        const renderId = (window.__renderResultsId = (window.__renderResultsId || 0) + 1);
        let i = firstShown + 1;
        function renderStep() {
            if (window.__renderResultsId !== renderId) return;
            const deadline = (typeof performance !== 'undefined' && performance.now)
                ? performance.now() + 12 : 0;
            while (i < objects.length) {
                addOne(i);
                i++;
                if (i < objects.length && performance.now() > deadline) break;
            }
            flushCards();
            if (i < objects.length) {
                requestAnimationFrame(renderStep);
            } else if (hasCountries && landTitleShown && window.mobileSheet) {
                // Landtitel: exacte telling. De bouw zelf heeft `shown`
                // inmiddels aangevuld; landTitleShown is de volledige
                // telling van hierboven, shownCount telt mee wat er in
                // de lijsten staat.
                const countryList = (opts && opts.countries) ? opts.countries : [];
                const countryNames = countryList.length <= 1 ? countryList.join('') :
                    countryList.slice(0, -1).join(', ') + ' en ' + countryList[countryList.length - 1];
                const n = landTitleShown.length;
                window.mobileSheet.setTitle(n === 0 ? 'Geen campings' :
                    n + (n === 1 ? ' camping in ' : ' campings in ') + countryNames);
            }
        }
        requestAnimationFrame(renderStep);
    }
}

// === MAP MENU (svr.nl link + Uitloggen) ===
window.toggleMapMenu = function() {
    const existingMenu = document.getElementById('map-actions-menu');
    if (existingMenu) {
        existingMenu.remove();
        if (window._closeMapMenuOnOutsideClick) {
            document.removeEventListener('click', window._closeMapMenuOnOutsideClick);
        }
        return;
    }

    const btn = document.getElementById('menuBtn');
    const rect = btn.getBoundingClientRect();

    // Position: fixed t.o.v. de viewport en direct aan <body> gehangen (niet
    // aan #menu-btn-wrapper) zodat dit menu altijd bovenop alles verschijnt,
    // ongeacht eventuele position/overflow/stacking-context verschillen tussen
    // de mobiele en desktop CSS-layout van .map-actions-stack. Dit is hetzelfde
    // betrouwbare patroon (position: fixed, hoge z-index) als het login-overlay,
    // dat al bewezen op beide platformen goed werkt.
    const menu = document.createElement('div');
    menu.id = 'map-actions-menu';
    menu.style.cssText = `
        position: fixed;
        top: ${rect.top}px;
        left: ${Math.max(8, rect.left - 198)}px;
        background: white; border-radius: 10px; box-shadow: 0 4px 6px rgba(0,0,0,0.2);
        min-width: 190px; z-index: 10000; overflow: hidden;
    `;
    menu.innerHTML = `
        <button id="menu-open-svr" style="
            display: block; width: 100%; padding: 12px 16px; border: none; background: none;
            text-align: left; font-size: 15px; color: #333; cursor: pointer; border-bottom: 1px solid #eee;
        "><i class="fas fa-globe" style="width: 20px; margin-right: 8px;"></i>www.svr.nl</button>
        <button id="menu-favorites" style="
            display: block; width: 100%; padding: 12px 16px; border: none; background: none;
            text-align: left; font-size: 15px; color: #333; cursor: pointer; border-bottom: 1px solid #eee;
        "><i class="fa-solid fa-heart" style="width: 20px; margin-right: 8px; color: #d11a2a;"></i>Toon favorieten</button>
        <button id="menu-thumbs" style="
            display: block; width: 100%; padding: 12px 16px; border: none; background: none;
            text-align: left; font-size: 15px; color: #333; cursor: pointer;
        "><i class="fa-solid fa-image" style="width: 20px; margin-right: 8px; color: var(--svr-blue);"></i><span id="menu-thumbs-label"></span></button>
    `;
    document.body.appendChild(menu);

    document.getElementById('menu-open-svr').addEventListener('click', () => {
        window.open('https://www.svr.nl', '_blank');
        window.toggleMapMenu();
    });

    document.getElementById('menu-favorites').addEventListener('click', () => {
        window.toggleMapMenu();
        window.showFavorites();
    });

    const thumbsLabel = document.getElementById('menu-thumbs-label');
    if (thumbsLabel) thumbsLabel.textContent = showThumbnailsEnabled() ? 'Foto\u2019s in tegels: aan' : 'Foto\u2019s in tegels: uit';
    document.getElementById('menu-thumbs').addEventListener('click', () => {
        setShowThumbnails(!showThumbnailsEnabled());
        const lbl = document.getElementById('menu-thumbs-label');
        if (lbl) lbl.textContent = showThumbnailsEnabled() ? 'Foto\u2019s in tegels: aan' : 'Foto\u2019s in tegels: uit';
    });

    // Sluit het menu bij een tap buiten het menu/de knop, maar pas vanaf de
    // volgende event-cyclus zodat de klik die het menu opende het niet meteen
    // weer sluit.
    setTimeout(() => {
        window._closeMapMenuOnOutsideClick = function(e) {
            const m = document.getElementById('map-actions-menu');
            if (m && !m.contains(e.target) && !btn.contains(e.target)) {
                window.toggleMapMenu();
            }
        };
        document.addEventListener('click', window._closeMapMenuOnOutsideClick);
    }, 0);
};

// Veranker elk help-item aan zijn doelknop op basis van de werkelijke
// geometrie bij het tonen. Vaste pixelposities in HTML/CSS raakten uit
// lijn zodra de layout veranderde (dynamische actieknoppenstack, breder
// logo, andere schermhoogte per toestel).
function positionHelpItems() {
    const vw = window.innerWidth;
    function rectOf(selector) {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return (r.width && r.height) ? r : null;
    }
    function place(id, setup) {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.display = 'flex';
        el.style.transform = '';
        if (!setup(el)) el.style.display = 'none';
    }
    // Zoekveld: bubbel aan de linker schermrand (mobiel), pijl blijft op
    // het midden van het veld wijzen via een grote linkermarge.
    place('help-item-search', function (el) {
        const r = rectOf('#searchInput');
        if (!r) return false;
        const bubbleLeft = isDesktopView() ? r.left : 12;
        el.style.left = Math.max(8, bubbleLeft) + 'px';
        el.style.right = 'auto';
        el.style.top = (r.bottom + 10) + 'px';
        el.style.bottom = 'auto';
        const arrow = el.querySelector('.help-arrow');
        if (arrow) arrow.style.marginLeft = Math.max(6, (r.left + r.width / 2) - bubbleLeft - 6) + 'px';
        return true;
    });
    // Info-knop: bubbel rechts uitgelijnd, met dezelfde 22px tussenruimte
    // tot de zoekbalk-bubbel als tussen de knoppenbubbles onderling; de
    // pijl is een korte driehoek (24px) in plaats van een lange spits.
    place('help-item-info', function (el) {
        const r = rectOf('#infoBtn');
        if (!r) return false;
        el.style.right = Math.max(8, vw - r.right) + 'px';
        el.style.left = 'auto';
        const arrowH = 24;
        let textTop = r.bottom + 10 + arrowH + 4;
        const searchEl = document.getElementById('help-item-search');
        if (searchEl && searchEl.style.display !== 'none') {
            textTop = Math.max(textTop, searchEl.getBoundingClientRect().bottom + 22);
        }
        // move up a bit per request
        textTop -= 14;
        el.style.top = (textTop - arrowH - 4) + 'px';
        el.style.bottom = 'auto';
        const arrow = el.querySelector('.help-arrow');
        if (arrow) {
            arrow.style.marginRight = Math.max(6, r.width / 2 - 6) + 'px';
            arrow.style.borderBottomWidth = arrowH + 'px';
        }
        return true;
    });
    if (!isDesktopView()) {
        var tile = rectOf('#sheet-list .sheet-item-active') || rectOf('#sheet-list .camping-card');
        var btns = { filter: rectOf('#filterBtn'), locate: rectOf('#locateBtn'), menu: rectOf('#menuBtn') };
        if (tile) {
            var upEl = document.getElementById('help-item-sheet-up');
            var filterEl = document.getElementById('help-item-filter');
            var locateEl = document.getElementById('help-item-locate');
            var menuEl = document.getElementById('help-item-menu');
            var sideEl = document.getElementById('help-item-sheet');

            // helper: place right column tight near icons (triangle arrows again per request)
            function placeRightNearIcon(el, btnRect, extraGap) {
                if (!el || !btnRect) return;
                el.style.display='flex';
                el.style.flexDirection='row';
                el.style.alignItems='center';
                el.style.right = (vw - btnRect.left + 14 + (extraGap||0)) + 'px';
                el.style.left='auto';
                el.style.bottom='auto';
                el.style.top = (btnRect.top + btnRect.height/2) + 'px';
                el.style.transform='translateY(-50%)';
                el.style.transition='none';
            }

            // 3 stacked icons right side, near icons – decrease spaces, keep menu at current pos
            placeRightNearIcon(menuEl, btns.menu, 0);
            placeRightNearIcon(locateEl, btns.locate, 0);
            placeRightNearIcon(filterEl, btns.filter, 0);
            // Decrease gaps: move locate -6px up, filter -12px up relative to button centers, menu stays
            if (locateEl) {
                var curTop = parseFloat(locateEl.style.top) || 0;
                locateEl.style.top = (curTop - 12) + 'px';
            }
            if (filterEl) {
                var curTopF = parseFloat(filterEl.style.top) || 0;
                filterEl.style.top = (curTopF - 26) + 'px';
            }

            // up-chip: per latest request move up a bit (same gap as other 3 chips now), keep right shift
            if (upEl) {
                upEl.style.display='flex';
                upEl.style.flexDirection='column';
                upEl.style.alignItems='center';
                upEl.style.right='auto';
                upEl.style.transform='';
                upEl.style.transition='none';
                var upH = upEl.offsetHeight;
                var upLeft = 78;
                var upTop = tile.top - 1 - upH; // 3px up from prev +2 (was -6+8), per correction
                upEl.style.left = upLeft + 'px';
                upEl.style.top = upTop + 'px';
                var arr = upEl.querySelector('.help-arrow');
                if (arr) {
                    var upR = upEl.getBoundingClientRect();
                    // 5% from right side = 95% from left = center + 45% width, big step right
                    arr.style.marginLeft = (upR.width * 0.45) + 'px';
                }
            }

            // sideways chip middle tile, text shortened, moved right a bit
            if (sideEl) {
                sideEl.style.display='flex';
                sideEl.style.flexDirection='row';
                sideEl.style.alignItems='center';
                sideEl.style.right='auto';
                sideEl.style.transform='';
                sideEl.style.transition='none';
                var sideH = sideEl.offsetHeight;
                var sideW = sideEl.offsetWidth;
                var tileCenterY = tile.top + tile.height/2;
                var sideTop = tileCenterY - sideH/2;
                sideTop = Math.max(tile.top + 6, Math.min(tile.top + tile.height - sideH - 6, sideTop));
                sideEl.style.top = sideTop + 'px';
                var tileCx2 = tile.left + tile.width/2;
                var sideLeft = tileCx2 - sideW/2 + 22;
                sideLeft = Math.max(8, Math.min(vw - sideW - 8, sideLeft));
                sideEl.style.left = sideLeft + 'px';
                var ar = sideEl.querySelector('.help-arrow');
                if (ar) ar.style.marginLeft='8px';
            }
        } else {
            ['help-item-sheet-up','help-item-sheet','help-item-filter','help-item-locate','help-item-menu'].forEach(function(id){
                var e=document.getElementById(id); if(e) e.style.display='none';
            });
        }
    } else {
        // desktop: right column tight 14/18/22 diagonal not stretched
        function placeRightDesk(id, sel, extra) {
            place(id, function (el) {
                let r = null;
                for (let i=0;i<sel.length&&!r;i++) r = rectOf(sel[i]);
                if (!r) return false;
                const gap=14+(extra||0);
                el.style.right = (vw - r.left + gap)+'px';
                el.style.left='auto';
                el.style.top = (r.top + r.height/2 -4)+'px';
                el.style.bottom='auto';
                el.style.transform='translateY(-50%)';
                return true;
            });
        }
        placeRightDesk('help-item-menu',['#menuBtn'],0);
        placeRightDesk('help-item-locate',['#locateBtn'],4);
        placeRightDesk('help-item-filter',['#filterBtn'],8);
        var upDesk = document.getElementById('help-item-sheet-up');
        if (upDesk) upDesk.style.display='none';
    }
}

window.showHelp = function() {
    const dynamicText = document.getElementById('dynamic-help-text');
    if (isListView) { dynamicText.innerText = 'Terug naar boven scrollen'; }
    else { dynamicText.innerText = 'Toon jouw huidige locatie'; }
    document.getElementById('help-overlay').style.display = 'block';
    // First immediate placement (tile known), stretch in rAF.
    positionHelpItems();
    // De knoppenstack volgt het sheet met een eigen transitie: als het
    // sheet nog onderweg is, staan de knoppen bij de eerste positionering
    // op hun oude plek. Herverankeren na settle zonder krimp (hysteresis in setStretch).
    setTimeout(function () {
        const overlay = document.getElementById('help-overlay');
        if (overlay && overlay.style.display === 'block') positionHelpItems();
    }, 500);
};

// Versiepobe: vergelijkt de lokaal draaiende versie met de serverversie
// (version.json). Zo komt een nieuwe release ook door op installaties waarvan
// de Service Worker niet (tijdig) wordt bijgewerkt - de SW-update hangt af van
// CDN-cache en browser-update-throttling en kan daardoor lang achterblijven.
let __versionCheckDone = false;
window.checkForAppVersionUpdate = function() {
    if (__versionCheckDone) return;
    __versionCheckDone = true;
    if (!navigator.onLine) return;

    // Unieke querystring forceert een CDN-miss; no-store ontwijkt de browser-cache.
    fetch('./version.json?t=' + Date.now(), { cache: 'no-store' })
        .then((r) => {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        })
        .then((data) => {
            if (!data || typeof data.version !== 'string') return;
            if (data.version === window.SVR_PWA_VERSION) return;

            // Reload-loop-begrenzing per doelversie: hooguit één automatische
            // reload per minuut per versie. Een eerdere poging die op oude
            // code landde (bv. SW-cache nog niet bij) blokkeert een latere
            // poging niet voor de rest van de sessie.
            try {
                const prev = JSON.parse(sessionStorage.getItem('svr-update-reloaded') || 'null');
                if (prev && prev.version === data.version && (Date.now() - prev.at) < 60000) return;
                sessionStorage.setItem('svr-update-reloaded', JSON.stringify({ version: data.version, at: Date.now() }));
            } catch (e) { /* sessionStorage kan ontbreken; dan gewoon herladen */ }

            const toast = document.createElement('div');
            toast.className = 'app-update-toast';
            toast.textContent = 'Nieuwe versie ' + data.version + ' beschikbaar - opnieuw laden...';
            document.body.appendChild(toast);

            setTimeout(() => window.location.reload(), 1200);
        })
        .catch(() => { /* Stil negeren: offline of CDN-storing. */ });
};

// Pagina uit BFCache/recents hervat (Android-PWA): er draait dan nog de oude
// pagina-instantie, zonder nieuwe fetch en zonder versiepobe. Forceer een
// verse load, zodat updatecheck en versiepobe normaal lopen.
window.addEventListener('pageshow', function (e) {
    if (e.persisted) window.location.reload();
});

// Geen login meer nodig: de app gebruikt de open API van svr-backend en start direct.
async function initApp() {
    console.log('🚀 SVR PWA Start (API-modus, geen login nodig)');
    window.checkForAppVersionUpdate();
    window.initializeApp();
}

window.initializeApp = function() {
    // Op mobiel start het sheet al open op peek. De historie moet dat ook
    // weerspiegelen, anders sluit de eerste back-druk het sheet in plaats
    // van het netjes naar beneden te schuiven.
    const initialView = (!isDesktopView() && window.mobileSheet && window.mobileSheet.isOpen()) ? 'list' : 'map';

    // Basis-history-entry die de oorsprong van de app vastlegt én fungeert als
    // herkenbaar 'laatste punt' voor de Android-back-bevestiging.
    history.replaceState({ view: initialView, __svrBase: true }, "");

    // Niet-geïnstalleerde app: houd een guard-entry boven de basis-entry. Zo
    // wordt een 'laatste' Android-back-press door popstate onderschept (toast +
    // opnieuw pushen) i.p.v. de app direct te laten verlaten. Bij een
    // geïnstalleerde PWA is dat niet nodig (back sluit naar de app-lijst).
    if (typeof window.isAppInstalled === 'function' && !window.isAppInstalled()) {
        history.pushState({ view: initialView }, "", window.location.pathname);
    }

    // Reset filters on startup
    window.currentFilters = [];
    // Clear filters cookie
    document.cookie = "filters=[]; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    // Clear cache to ensure we load the full dataset (unfiltered) on fresh start
    localStorage.removeItem('svrc_cache_campsites');

    // Set version display
    const verDisplay = document.getElementById('pwa-version-display');
    if (verDisplay) verDisplay.textContent = `v${window.SVR_PWA_VERSION}`;

    // Headerhoogte vaststellen voordat kaart en sheet gaan renderen, zodat ze
    // niet eerst op de verkeerde hoogte staan en dan verspringen.
    window.syncHeaderHeight();

    // Load campingdata via de API (Single Source of Truth)
    // This renders the initial map view with all campings
    window.loadStaticCampsites();
    
    // Filterdata wordt bewust níét meer op de achtergrond opgehaald bij de
    // start: dat kostte bij elke start een volledige /api/filter-data-call.
    // De data wordt pas geladen bij het eerste openen van het filterpaneel
    // (zie toggle_filters) en daarna uit de localStorage-cache hergebruikt.

    if (!localStorage.getItem('svrc_help_shown')) {
        // Only set the flag if the help screen is shown as part of the initial flow
        window.shouldShowPWAAfterHelp = true; 
        setTimeout(() => { window.showHelp(); localStorage.setItem('svrc_help_shown', 'true'); }, 2500);
    } else {
        // If help screen is not shown, or already shown, trigger PWA prompt check directly
        // after a slight delay to avoid interfering with initial load.
        setTimeout(() => { 
            // Only show prompt if it hasn't been handled via initial help screen.
            // In this 'else' block, it means help was NOT shown, so the prompt should show.
            window.shouldShowPWAAfterHelp = true; // Set flag to true for direct call
            window.closeHelpOverlayAndShowPWA(); 
        }, 3000); 
    }
};

// Function to close the help overlay and potentially show PWA install prompt
window.closeHelpOverlayAndShowPWA = function() {
    const helpOverlay = document.getElementById('help-overlay');
    if (helpOverlay) {
        helpOverlay.style.display = 'none';
        logDebug("Help overlay gesloten.");
    }
    
    // Only show the PWA prompt if the flag is set (meaning it's part of the initial flow)
    if (window.shouldShowPWAAfterHelp && window.isAppInstalled && !window.isAppInstalled()) {
        if (window.isIOS && window.isIOS()) {
            logDebug("Platform is iOS. Toon iOS instructies na sluiten help-overlay.");
            window.showIOSInstructions();
        } else if (window.showInstallPromotion) { // For Android/Desktop
            logDebug("Attempting to show PWA install promotion after help overlay close.");
            window.showInstallPromotion();
        }
    }
    window.shouldShowPWAAfterHelp = false; // Reset the flag after checking/showing
};

$(document).ready(() => {
    initApp();
});

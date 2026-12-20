const PROD_API_BASE = 'https://svr-backend.e60-manuels.workers.dev';
// Lokale Worker voor ontwikkellokaal testen, bijv. 'http://localhost:8787'.
// Alleen van toepassing op localhost; leeg = productie.
const LOCAL_DEV_API_BASE = '';

function resolveApiBase() {
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') return PROD_API_BASE;
    let override = '';
    try { override = localStorage.getItem('svrc_api_base') || ''; } catch (e) { /* localStorage niet beschikbaar */ }
    return override || LOCAL_DEV_API_BASE || PROD_API_BASE;
}

const API_BASE = resolveApiBase();
window.API_BASE = API_BASE;
window.SVR_PWA_VERSION = '1.7.177';

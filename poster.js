const axios = require('axios');

const checks = new Map();
const limit = 128;
const successTTL = 60 * 60 * 1000;
const failureTTL = 5 * 60 * 1000;

// Only automatic TMDb assets reach this function. Never proxy arbitrary URLs.
async function resolvePoster(url, enabled, signal) {
    const match = /^https:\/\/image\.tmdb\.org\/t\/p\/(?:original|w\d+)\/([\w.-]+)$/i.exec(url);
    if (!match) return url;
    const source = 'image.tmdb.org/t/p/original/' + match[1];
    const direct = 'https://' + source;
    if (!enabled || signal?.aborted) return direct;
    const proxy = 'https://wsrv.nl/?url=' + source + '&w=1024&h=1024&fit=contain&output=png';
    const previous = checks.get(source);
    if (previous?.expires > Date.now()) return previous.ok ? proxy : direct;

    // Presence serializes updates. A cancelled lookup must not poison a later one.
    let ok = false;
    try {
        const response = await axios.head(proxy, { timeout: 3500, maxRedirects: 0, signal });
        ok = response.status === 200 && /^image\/png(?:;|$)/i.test(response.headers['content-type'])
            && response.headers['content-length'] !== '0';
    } catch {
        // Timeout, network error or non-2xx response: keep the original poster.
    }
    if (signal?.aborted) return direct;
    checks.delete(source);
    if (checks.size >= limit) checks.delete(checks.keys().next().value);
    checks.set(source, { ok, expires: Date.now() + (ok ? successTTL : failureTTL) });
    if (!ok) console.warn('Portrait poster unavailable. Using the original TMDb image.');
    return ok ? proxy : direct;
}

module.exports = { resolvePoster };

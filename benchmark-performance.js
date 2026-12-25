// Run as a standalone process. Playback time is virtual, resource measurements are real.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');
const { setImmediate: tick, setTimeout: delay } = require('node:timers/promises');
const metadata = require('./metadata');
const logger = require('./logger');
const assert = require('node:assert/strict');
const axios = require('axios');
let api = 0;
axios.interceptors.request.use(() => { api++; throw new Error('Network disabled'); });
for (const name of Object.keys(logger)) logger[name] = () => {};
metadata.fetchMetadata = async () => ({ showTitle: 'Demo', tmdbEpisodeTitle: 'Pilot' });
const presence = require('./presence');
const config = presence.getConfig();
for (const key of Object.keys(config)) delete config[key];
Object.assign(config, { autoEpisode: true, customImage: [], slideshowInterval: 0 });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-perf-'));
const name = 'Demo S01E01.mkv';
const parsed = { title: 'Demo', season: 1, episode: 1, episodes: [1], mediaType: 'tv' };
const times = [];
let hits = 0, polls = 0, sets = 0, clears = 0, failed = 0, fail = false;
let now = 1700000000000;
const clock = Date.now;
Date.now = () => now;
function connect() {
    return { user: {
        async setActivity(payload) {
            sets++;
            if (fail) throw new Error('simulated');
        },
        async clearActivity() { clears++; if (fail) throw new Error('simulated'); }
    } };
}
let client = connect();
async function poll(position, mode = 'Playing', error = false) {
    polls++;
    now += 5000;
    fail = error;
    let status = { isOffline: true };
    if (mode !== 'Offline') {
        const t = performance.now();
        const ids = metadata.fetchCachedIds(dir, parsed);
        times.push(performance.now() - t);
        if (ids.tmdbID) hits++;
        status = { ...ids, parsed, fileName: name, rawFileName: name, filePath: path.join(dir, name),
            debugIds: { txt: {}, cache: {} }, position, duration: 7200,
            isPlaying: mode === 'Playing', isPaused: mode === 'Paused', isStopped: mode === 'Stopped' };
    }
    try { await presence.handleStatus(status, client); }
    catch (err) {
        if (!error || err.message !== 'simulated') throw err;
        failed++;
    }
    if (polls % 16 === 0) await tick();
}

async function run() {
    fs.writeFileSync(path.join(dir, 'rpc_cache.json'), JSON.stringify({
        Demo: { idtmdb: '42', debugInfo: { cleanTitle: 'Demo' }, padding: 'x'.repeat(32768) }
    }));
    const loop = monitorEventLoopDelay({ resolution: 1 });
    loop.enable();
    await delay(5);
    loop.reset();
    const start = performance.now(), cpu = process.cpuUsage();
    for (let i = 0; i < 1440; i++) await poll(i * 5);
    const stable = sets;
    for (let i = 0; i < 6; i++) await poll(7195, 'Paused');
    for (const pos of [7195, 70, 400, 405]) await poll(pos);
    config.customImage = ['https://example.org/a', 'https://example.org/b'];
    config.slideshowInterval = 10;
    for (let i = 0; i < 6; i++) await poll(410 + i * 5);
    for (let i = 0; i < 4; i++) await poll(0, 'Stopped');
    await poll(0, 'Offline', true);
    for (let i = 0; i < 12; i++) await poll(0, 'Offline');
    await poll(0, 'Playing', true);
    await poll(5);
    presence.disconnect();
    client = connect();
    await poll(10);
    await tick();
    loop.disable();
    const usage = process.cpuUsage(cpu);
    const ms = performance.now() - start;
    assert.equal(failed, 2);
    assert.equal(hits, times.length);
    times.sort((a,b) => a-b);
    const percentile = p => times[Math.ceil(times.length*p)-1].toFixed(4);
    console.log('Simulated MPC / Discord / metadata, 5s steps. Stable 2h sets:', stable);
    console.log({ polls, sets, clears, skipped: polls - sets - clears, failed, api,
        idCache: hits + '/' + times.length, jsonMedianMs: percentile(.5), jsonP95Ms: percentile(.95) });
    console.log('Real process:', { elapsedMs: ms.toFixed(2), cpuMs: (usage.user + usage.system)/1000,
        peakRSSMiB: (process.resourceUsage().maxRSS/1024).toFixed(2),
        loopP95Ms: (loop.percentile(95)/1e6).toFixed(2) });
}
run().finally(() => {
    Date.now = clock;
    presence.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
}).catch(err => { console.error(err); process.exitCode = 1; });

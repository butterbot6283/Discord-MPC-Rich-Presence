const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const axios = require('axios');
const mpc = require('../mpc');
const metadata = require('../metadata');
const logger = require('../logger');
const tick = () => new Promise(resolve => setImmediate(resolve));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-rpc-'));
const a = path.join(dir, 'A'), b = path.join(dir, 'B');
for (const folder of [a, b]) fs.mkdirSync(folder);
const name = 'Show S01E01.mkv';
const status = folder => ({
    rawFileName: name, fileName: name, filePath: path.join(folder, name),
    position: 5, duration: 90, isPlaying: true, isPaused: false, isStopped: false,
    debugIds: { txt: {}, cache: {} }
});
const events = [];
const client = { user: {
    async setActivity(payload) { events.push(payload); },
    async clearActivity() { events.push('clear'); }
} };

const realFetch = metadata.fetchMetadata;
let lookup;
metadata.fetchMetadata = (...args) => lookup(...args);
for (const key of Object.keys(logger)) logger[key] = () => {};
const presence = require('../presence');
const config = presence.getConfig();
const original = { ...config };
test.beforeEach(() => {
    events.length = 0;
    Object.assign(config, { autoPoster: true, autoEpisode: true, autoDate: true,
        customBigText: '', customImage: [], randomPoster: false, slideshowInterval: 0 });
    lookup = async () => ({});
});
test.afterEach(() => {
    presence.disconnect();
    Object.assign(config, original);
});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('offline cancels outstanding metadata even when the provider ignores abort', async () => {
    let release, signal;
    const started = new EventEmitter();
    lookup = (...args) => new Promise(resolve => {
        signal = args.at(-1);
        release = resolve;
        started.emit('ready');
    });
    const ready = once(started, 'ready');
    const pending = presence.handleStatus(status(a), client);
    await ready;
    await presence.handleStatus({ isOffline: true }, client);
    assert.equal(signal.aborted, true);
    release({ showTitle: 'stale' });
    await pending;
    assert.deepEqual(events, ['clear']);
});

test('slow lookup uses latest playback and runs only once', async () => {
    let release, calls = 0;
    const started = new EventEmitter();
    lookup = () => new Promise(resolve => {
        calls++;
        release = resolve;
        started.emit('ready');
    });
    const ready = once(started, 'ready');
    const pending = presence.handleStatus(status(a), client);
    await ready;
    await presence.handleStatus({ ...status(a), isPlaying: false, isPaused: true, position: 42 }, client);
    release({ showTitle: 'Show' });
    await pending;
    assert.equal(calls, 1);
    assert.equal(events[0].state, '0:42 / 1:30');
    assert.equal(events[0].smallImageText, 'Paused');
});

test('folder change and seasonal TXT changes refresh episode titles', { timeout: 5000 }, async () => {
    const file = folder => path.join(folder, 'titles_s02.txt');
    fs.writeFileSync(file(a), '1|First|2000');
    fs.writeFileSync(file(b), '1|Second|2001');
    for (const folder of [a, b]) await presence.handleStatus(status(folder), client);
    assert.deepEqual(events.map(p => p.state), ['S02E01: First', 'S02E01: Second']);
    const changed = new Promise(resolve => presence.setUpdateCallback(resolve));
    fs.writeFileSync(file(b), '1|Edited|2002');
    await changed;
    await presence.handleStatus(status(b), client);
    assert.equal(events.at(-1).state, 'S02E01: Edited');
    presence.setUpdateCallback(null);
    for (const folder of [a,b]) fs.unlinkSync(file(folder));
});

test('MPC accepts partial, numeric and labelled times with timeout', async t => {
    let html;
    t.mock.method(axios, 'get', async (url, opts) => {
        assert.ok(opts.timeout > 0);
        return { data: url.endsWith('info.html') ? 'MPC-BE' : html };
    });
    for (const [body, pos, dur] of [
        ['00:01:00', 60, 0],
        ['<p id="duration">90000</p><p id="position">5000</p>', 5, 90],
        ['12:34:56<p id="positionstring">00:00:04</p><p id="durationstring">00:20:00</p>', 4, 1200],
        ['', 0, 0]
    ]) {
        html = body;
        const result = await mpc.getMpcStatus({});
        assert.deepEqual([result.position, result.duration, result.playerAppearance.name], [pos, dur, 'MPC-BE']);
    }
});

test('group A cache cannot serve group B', async t => {
    const cache = path.join(a, 'rpc_cache.json');
    fs.writeFileSync(cache, JSON.stringify({ Show: {
        showTitle: 'Show', configState: 'ok-GRP:true-TVFILE:false', group: 'A',
        posterCacheVersion: 2, idtmdb: '42', episodes: { GROUP_S1E1: { tmdbEpisodeTitle: 'Old' } }
    } }));
    let requests = 0;
    t.mock.method(axios, 'get', async () => { requests++; throw new Error('offline'); });
    const load = group => realFetch('42', group, null, status(a).filePath, name,
        { dont: 'ok', personal_tmdb_token: 'dummy', autoPoster: true });
    assert.equal((await load('A')).tmdbEpisodeTitle, 'Old');
    assert.equal(requests, 0);
    assert.notEqual((await load('B')).tmdbEpisodeTitle, 'Old');
    assert.ok(requests > 0);
});

test('disconnect and failed login schedule just one retry', async t => {
    const { start } = require('../index');
    let retries = 0;
    t.mock.method(global, 'setTimeout', (_, ms) => { assert.equal(ms, 5000); retries++; });
    class Client extends EventEmitter {
        async login() { this.emit('disconnected'); throw new Error('offline'); }
        async destroy() { this.emit('disconnected'); }
    }
    const stop = start(Client);
    await tick();
    await stop();
    assert.equal(retries, 1);
});

test('playing, paused and idle preserve RPC fields and movie overrides', async t => {
    t.mock.method(Date, 'now', () => 1700000000000);
    lookup = async () => ({
        showTitle: 'Film', mediaType: 'movie', tmdbTagline: 'Tagline',
        mediaUrl: 'https://example.org/', tmdbReleaseDate: '2020', posters: ['poster']
    });
    const film = { ...status(b), fileName: 'Film.mkv', rawFileName: 'Film.mkv',
        filePath: path.join(b, 'Film.mkv'), playerAppearance: mpc.DEFAULT_PLAYER_APPEARANCE };
    await presence.handleStatus(film, client);
    await presence.handleStatus({ ...film, isPlaying: false, isPaused: true }, client);
    await presence.handleStatus({ ...film, isPlaying: false, isStopped: true }, client);
    assert.deepEqual(events[0], {
        name: undefined, details: 'Film', state: 'Film.mkv', type: 3, statusDisplayType: 2,
        startTimestamp: 1699999995000, endTimestamp: 1700000085000,
        smallImageKey: 'https://i.imgur.com/8IYhOc2.png', smallImageText: '(2020)',
        largeImageKey: 'poster', largeImageText: '"Tagline"', detailsUrl: 'https://example.org/'
    });
    assert.equal(events[1].name, 'Film');
    assert.equal(events[1].state, '0:05 / 1:30');
    assert.equal(events[1].smallImageKey, 'https://i.imgur.com/CCg9fxf.png');
    assert.equal(events[2].state, 'Nothing is playing');
    assert.equal(events[2].largeImageKey, film.playerAppearance.largeImageKey);
    assert.equal(events[2].buttons[0].url, 'https://github.com/butterbot6283/Discord-MPC-Rich-Presence');
});

test('single MPC read while a previous poll is still running', async t => {
    const { start } = require('../index');
    let interval, resolve, calls = 0;
    t.mock.method(global, 'setInterval', fn => { interval = fn; return 1; });
    t.mock.method(mpc, 'getMpcStatus', () => {
        calls++;
        return new Promise(done => { resolve = done; });
    });
    class Client extends EventEmitter {
        user = client.user;
        async login() { this.emit('ready'); }
        async destroy() {}
    }
    const stop = start(Client);
    interval();
    interval();
    assert.equal(calls, 1);
    resolve({ isOffline: true });
    await tick();
    assert.equal(calls, 2);
    await stop();
    resolve({ isOffline: true });
    await tick();
    assert.deepEqual(events, ['clear']);
});

test('fansub release uses TV search and shares one cache across episodes', async t => {
    const { cleanName, metadataName, parseSeasonEpisode } = require('../utils');
    const raw = '[Trix] Cyberpunk Edgerunners 01 (BD 1080p AV1) [915ECA70].mkv';
    const normalize = file => cleanName(metadataName(file), {});
    assert.equal(parseSeasonEpisode(raw).episode, 1);
    for (const movie of ['Apollo 13 (BD 1080p AV1).mkv', 'Blade Runner 2049.mkv']) {
        assert.equal(metadataName(movie), movie);
    }
    const urls = [];
    t.mock.method(axios, 'get', async url => {
        urls.push(new URL(url));
        if (url.includes('/search/')) return { data: { results: [{ id: 123, name: "Cyberpunk: Edgerunners" }] } };
        if (url.includes('/season/')) return { data: { episodes: [{ episode_number: 1, name: 'Let You Down' }] } };
        return { data: { name: 'Cyberpunk: Edgerunners', images: { posters: [] } } };
    });
    const data = await realFetch(null, null, null, path.join(b, raw), normalize(raw),
        { personal_tmdb_token: 'dummy', autoPoster: true });
    assert.equal(urls[0].pathname, '/3/search/tv');
    assert.equal(urls[0].searchParams.get('query'), 'Cyberpunk Edgerunners');
    assert.equal(data.tmdbEpisodeTitle, 'Let You Down');
    assert.equal(String(metadata.fetchCachedIds(b, normalize(raw.replace(' 01 ', ' 02 '))).tmdbID), '123');
});

test('a cached movie miss permits a romaji retry and a new positive cache hit', async t => {
    const title = 'Kono Subarashii Sekai ni Shukufuku o! Kurenai Densetsu';
    const filename = title.replaceAll(' ', '.') + '.2019.Dual.Audio.10.bits.DD.-EMBER.mkv';
    const folder = fs.mkdtempSync(path.join(dir, 'movie-'));
    const file = path.join(folder, filename);
    for (const movie of [filename, 'Disaster.Movie.2008.UNRATED.-RARBG.mp4']) {
        assert.equal((await metadata.fetchTitles(movie, file)).debugInfo.parsedEpisode, null);
    }
    const cache = path.join(folder, 'rpc_cache.json');
    fs.writeFileSync(cache, JSON.stringify({ [title]: {
        source: 'Not Found', configState: 'ok-GRP:false-TVFILE:false', posterCacheVersion: 2
    } }));
    let requests = 0;
    t.mock.method(axios, 'get', async url => {
        requests++;
        const q = new URL(url).searchParams;
        if (url.includes('/search/')) {
            const hit = q.get('query') === title.replace(' o!', ' wo!') && q.get('primary_release_year') === '2019';
            return { data: { results: hit ? [{ id: 532067, title: title.replace(" o!", " wo!"), release_date: "2019-08-30" }] : [] } };
        }
        return { data: { title: 'Legend of Crimson', images: { posters: [] } } };
    });
    const lookupMovie = () => realFetch(null, null, null, file, filename,
        { personal_tmdb_token: 'dummy', autoPoster: true, dont: 'ok' });
    assert.equal((await lookupMovie()).showTitle, 'Legend of Crimson');
    const count = requests;
    assert.equal((await lookupMovie()).showTitle, 'Legend of Crimson');
    assert.equal(requests, count);
});

test('MPC polling stays at five seconds across playback speeds, pause, stop and offline', async t => {
    const { start } = require('../index');
    let interval, ms, next;
    t.mock.method(global, 'setInterval', (fn, delay) => { interval = fn; ms = delay; return 1; });
    t.mock.method(global, 'clearInterval', () => {});
    t.mock.method(mpc, 'getMpcStatus', async () => next);
    t.mock.method(presence, 'handleStatus', async () => {});
    class Client extends EventEmitter {
        user = client.user;
        async login() { this.emit('ready'); }
        async destroy() {}
    }
    const stop = start(Client);
    await tick();
    const states = [1, 2, 1.25, null, 0.75].map(playbackRate => ({ playbackRate, isPlaying: true }));
    for (next of [...states, { isPaused: true }, { isStopped: true }, { isOffline: true }]) {
        interval();
        await tick();
        assert.equal(ms, 5000);
    }
    await stop();
});

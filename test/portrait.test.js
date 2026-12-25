const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');
const metadata = require('../metadata');
const logger = require('../logger');
const { resolvePoster } = require('../poster');
const { fetchTmdbDetails } = require('../tmdb');
const base = 'https://image.tmdb.org/t/p/';
const original = base + 'original/';
const legacy = base + 'w500/';
const png = { status: 200, headers: { 'content-type': 'image/png' } };
const proxy = name => 'https://wsrv.nl/?url=image.tmdb.org/t/p/original/' + name +
    '&w=1024&h=1024&fit=contain&output=png';

test('TMDb returns direct original URLs for both poster lists', async t => {
    t.mock.method(axios, 'get', async () => ({ data: {
        original_language: 'ja', name: 'Film', images: {
            posters: [{ iso_639_1: 'en', file_path: '/a.jpg' }, { iso_639_1: 'ja', file_path: '/b.jpg' }]
        }, posters: [{ iso_639_1: 'ja', file_path: '/b.jpg' }]
    } }));
    const result = await fetchTmdbDetails(123, 'movie', {}, null, null, null, null, 'dummy', 'Film', {});
    assert.deepEqual(result.postersEnglish, [original + 'a.jpg']);
    assert.deepEqual(result.postersJa, [original + 'b.jpg']);
});

test('bad status, non-image, timeout and abort use direct originals, with bounded retries', async t => {
    let now = 1;
    t.mock.method(Date, 'now', () => now);
    const head = t.mock.method(axios, 'head', async url => {
        if (now > 300000) return png;
        if (url.includes('timeout')) throw new Error('timeout');
        if (url.includes('bad')) return { status: 503, headers: png.headers };
        return { status: 200, headers: { 'content-type': 'text/html' } };
    });
    for (const name of ['bad.jpg','html.jpg','timeout.jpg']) {
        for (let i = 0; i < 5; i++) assert.equal(await resolvePoster(legacy + name, true), original + name);
    }
    assert.equal(head.mock.callCount(), 3);
    now += 300001;
    assert.equal(await resolvePoster(legacy + 'bad.jpg', true), proxy('bad.jpg'));
    const abort = new AbortController();
    abort.abort();
    assert.equal(await resolvePoster(legacy + 'cancel.jpg', true, abort.signal), original + 'cancel.jpg');
    assert.equal(await resolvePoster('https://example.org/a.jpg', true), 'https://example.org/a.jpg');
    assert.equal(head.mock.callCount(), 4);
});

test('live config changes preserve metadata, custom art, idle and fallback icons', { timeout: 10000 }, async t => {
    // Intercept config events without writing the user configuration.
    let changed;
    const watch = t.mock.method(fs, 'watch', (_, handler) => {
        changed = handler;
        return { on() {}, unref() {}, close() {} };
    });
    const posters = [legacy + 'ok.jpg', original + 'fail.jpg'];
    const lookup = t.mock.method(metadata, 'fetchMetadata', async () => ({
        posters, showTitle: 'Show', tmdbTagline: 'A tagline', tmdbReleaseDate: '2025'
    }));
    t.mock.method(metadata, 'fetchTitles', async () => ({}));
    for (const key of Object.keys(logger)) t.mock.method(logger, key, () => {});
    const head = t.mock.method(axios, 'head', async url => {
        if (url.includes('fail.jpg')) throw new Error('unavailable');
        return png;
    });
    const presence = require('../presence');
    watch.mock.restore();
    t.after(() => presence.disconnect());
    const config = presence.getConfig();
    Object.assign(config, { autoPoster: true, autoDate: true, customImage: [], customBigText: '',
        randomPoster: false, slideshowInterval: 0, portraitPoster: false });
    let payload;
    const client = { user: { async setActivity(p) { payload = p; } } };
    const status = { fileName: 'Show.mkv', rawFileName: 'Show.mkv', isPlaying: true,
        position: 4, duration: 120, debugIds: { txt: {}, cache: {} } };
    const render = state => presence.handleStatus({ ...status, ...state }, client);
    const read = fs.readFileSync;
    let next;
    t.mock.method(fs, 'readFileSync', (file, ...rest) =>
        file === path.resolve(__dirname, '../config.json') ? JSON.stringify(next) : read(file, ...rest));
    function toggle(value) {
        next = { ...presence.getConfig(), portraitPoster: value };
        return new Promise((resolve, reject) => {
            presence.setUpdateCallback(state => presence.handleStatus(state, client).then(resolve, reject));
            changed('change', 'config.json');
        });
    }
    await render();
    assert.equal(payload.largeImageKey, original + 'ok.jpg');
    const playingIcon = payload.smallImageKey;
    assert.ok(playingIcon);
    assert.equal(head.mock.callCount(), 0);
    await toggle(true);
    assert.equal(payload.largeImageKey, proxy('ok.jpg'));
    assert.ok(!('smallImageKey' in payload) && !('smallImageText' in payload));
    const paused = { isPlaying: false, isPaused: true };
    await render(paused);
    assert.equal(payload.largeImageKey, proxy('ok.jpg'));
    assert.ok(!('smallImageKey' in payload) && !('smallImageText' in payload));
    await toggle(false);
    assert.equal(payload.largeImageKey, original + 'ok.jpg');
    assert.ok(payload.smallImageKey && payload.smallImageKey !== playingIcon);
    assert.equal(payload.smallImageText, '(2025)');
    await toggle(true);
    assert.equal(lookup.mock.callCount(), 1);
    assert.equal(head.mock.callCount(), 1);
    assert.equal(posters[0], legacy + 'ok.jpg');
    presence.getConfig().customImage = [legacy + 'custom.jpg'];
    await render();
    assert.equal(payload.largeImageKey, legacy + 'custom.jpg');
    assert.equal(payload.smallImageKey, playingIcon);
    presence.getConfig().customImage = [];
    await render({ isPlaying: false, isStopped: true });
    assert.equal(payload.smallImageText, 'Idle');
    assert.ok(payload.smallImageKey);
    assert.equal(head.mock.callCount(), 1);
    presence.getConfig().slideshowInterval = 1;
    const time = Date.now();
    t.mock.method(Date, 'now', () => time + 2000);
    await render();
    assert.equal(payload.largeImageKey, original + 'fail.jpg');
    assert.equal(payload.smallImageKey, playingIcon);
    await render(paused);
    assert.ok(payload.smallImageKey && payload.smallImageKey !== playingIcon);
    assert.equal(head.mock.callCount(), 2);
    presence.getConfig().autoPoster = false;
    await render();
    assert.equal(payload.largeImageKey, require('../mpc').DEFAULT_PLAYER_APPEARANCE.largeImageKey);
    assert.equal(payload.smallImageKey, playingIcon);
    assert.equal(head.mock.callCount(), 2);
});

// Exercise the menu entry points with simulated terminal and GUI responses.
// No native windows, PM2 commands or real configuration writes are needed.
for (const mode of ['tui', 'winforms', 'kdialog']) {
    test(mode + ' offers portrait mode and saves OFF → ON → OFF', () => {
        const vm = require('node:vm');
        const writes = [];
        const choices = mode === 'tui' ? ['4','6','6','0','0'] : ['switches','portrait','portrait','back','exit'];
        const choose = () => { assert.ok(choices.length); return choices.shift(); };
        const stubs = {
            fs: {
                existsSync: () => true,
                readFileSync: () => '{"customImage":[],"cleanRegex":[]}',
                writeFileSync: (_, data) => writes.push(JSON.parse(data).portraitPoster)
            },
            readline: { createInterface: () => ({ question: (_, fn) => fn(choose()), close() {} }) },
            child_process: {
                execSync: () => '[]',
                spawnSync: (command, args) => {
                    if (args.includes('-ItemsB64') || args.includes('--menu')) {
                        const items = command === 'powershell'
                            ? JSON.parse(Buffer.from(args[args.indexOf('-ItemsB64') + 1], 'base64').toString()).map(i => i.tag)
                            : args;
                        const key = choose();
                        assert.ok(items.includes(key));
                        return { status: 0, stdout: key };
                    }
                    return { status: 0, stdout: '[]' };
                }
            }
        };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../menu.js'), 'utf8'), {
            require: id => stubs[id] || require(id), __dirname: path.dirname(__dirname), Buffer,
            process: { env: { MPC_UI: mode }, stdout: { write() {} } },
            console: { log() {}, clear() {}, error() {} }
        }, { timeout: 2000 });
        assert.deepEqual(writes, [false, true, false]);
        assert.equal(choices.length, 0);
    });
}

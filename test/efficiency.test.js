const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const axios = require('axios');
const { parseMedia } = require('../parser');
const metadata = require('../metadata');
const realFetch = metadata.fetchMetadata;
const logger = require('../logger');
let lookup, logs;
metadata.fetchMetadata = (...args) => lookup(...args);
for (const key of Object.keys(logger)) logger[key] = () => {};
logger.logOffline = () => logs++;
const presence = require('../presence');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-test-'));
fs.mkdirSync(path.join(dir, 'other'));
const name = '[Kusonime] Korra Book 3 - 01-02.mkv';
const events = [];
let client, status, now;
const poll = changes => presence.handleStatus({ ...status, ...changes }, client);
const pause = { isPlaying: false, isPaused: true };
const offline = { isOffline: true };
test.beforeEach(async t => {
    now = 1700000000000;
    t.mock.method(Date, 'now', () => now);
    logs = events.length = 0;
    lookup = async () => ({});
    client = { user: {
        async setActivity(p) { events.push(p); },
        async clearActivity() { events.push('clear'); }
    } };
    const config = presence.getConfig();
    for (const key of Object.keys(config)) delete config[key];
    Object.assign(config, { autoEpisode: true, autoDate: true, autoPoster: true });
    status = { rawFileName: name, fileName: name, filePath: path.join(dir,name),
        parsed: await parseMedia(name), position: 10, duration: 100, isPlaying: true,
        isPaused: false, isStopped: false, debugIds: { txt: {}, cache: {} } };
});
test.afterEach(() => presence.disconnect());
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('first and second halves use local titles and dates, including paused rewind', async t => {
    const file = path.join(dir, 'titles_s03.txt');
    fs.writeFileSync(file, '1|First|2014\n2|Second|2015');
    t.after(() => fs.unlinkSync(file));
    await poll({ position: 49.999 });
    await poll({ position: 50 });
    await poll({ position: 40, ...pause });
    assert.deepEqual(events.map(p => p.state), ['S03E01: First', 'S03E02: Second', '0:40 / 1:40']);
    assert.equal(events[1].largeImageText, '(2015)');
    assert.equal(events[2].largeImageText, 'S03E01: First');
    assert.equal(status.parsed.episode, 1);
    assert.equal(events[1].endTimestamp - events[1].startTimestamp, 100000);
});

test('direct second-half start, unknown duration and filename-only playback', async () => {
    await poll({ parsed: undefined, filePath: null, position: 75 });
    await poll({ parsed: undefined, filePath: null, position: 75, duration: 0 });
    assert.deepEqual(events.map(p => p.state), ['Episode 2', 'Episode 1']);
});

test('a late first-half lookup cannot replace the new TMDb title', async () => {
    let release;
    lookup = (id, group, mal, file, { local }) => local.media.episode === 1 ?
        new Promise(resolve => { release = resolve; }) : { showTitle: 'Korra', tmdbEpisodeTitle: 'Second' };
    const first = poll();
    await new Promise(resolve => setImmediate(resolve));
    await poll({ position: 51 });
    release({ tmdbEpisodeTitle: 'First' });
    await first;
    assert.deepEqual(events.map(p => p.state), ['S03E02: Second']);
});

test('legacy filename entry survives a canonical second-episode cache hit', async t => {
    const file = path.join(dir, 'rpc_cache.json');
    fs.writeFileSync(file, JSON.stringify({ Korra: { idtmdb: '42', showTitle: 'Korra',
        configState: 'undefined-GRP:false-TVFILE:false', posterCacheVersion: 2,
        episodes: { [name]: { tmdbEpisodeTitle: 'First' }, S3E2: { tmdbEpisodeTitle: 'Second' } } } }));
    t.after(() => fs.unlinkSync(file));
    const get = t.mock.method(axios, 'get', async () => { throw new Error('offline'); });
    lookup = realFetch;
    await poll({ position: 80 });
    assert.ok(JSON.parse(fs.readFileSync(file)).Korra.episodes[name]);
    await poll();
    assert.deepEqual(events.map(p => p.state), ['S03E02: Second', 'S03E01: First']);
    assert.equal(get.mock.callCount(), 0);
});

test('drift accumulates from the last send, seeks, duration and path force updates', async () => {
    await poll();
    now += 5000;
    await poll({ position: 16 });
    assert.equal(events.length, 1);
    now += 5000;
    await poll({ position: 22 });
    await poll({ position: 35 });
    await poll({ position: 12 });
    await poll({ position: 12, duration: 101 });
    await poll({ position: 12, duration: 101, filePath: path.join(dir,'other',name) });
    assert.equal(events.length, 6);
});

test('speed changes preserve duration and correct position every five seconds', async () => {
    let position = 10;
    await poll({ playbackRate: 1, position });
    for (const playbackRate of [2, 2, 1.25, 1.25, 0.75, 0.75, 1]) {
        now += 5000;
        position += 5 * playbackRate;
        await poll({ playbackRate, position });
        const { startTimestamp, endTimestamp } = events.at(-1);
        assert.equal(now - startTimestamp, position * 1000);
        assert.equal(endTimestamp - startTimestamp, 100000);
    }
});

test('paused seek, resume, idle and reconnect', async () => {
    await poll();
    await poll(pause);
    await poll(pause);
    await poll({ ...pause, position: 15 });
    assert.equal(events[2].startTimestamp, now - 15000);
    await poll();
    const idle = { isPlaying: false, isStopped: true };
    await poll(idle);
    await poll(idle);
    presence.disconnect();
    await poll(idle);
    assert.equal(events.length, 6);
});

test('failed sends and clears retry, offline logs once and online resends', async () => {
    const good = { ...client.user };
    client.user.setActivity = async () => { throw new Error('fail'); };
    await assert.rejects(poll(), /fail/);
    client.user.setActivity = good.setActivity;
    await poll();
    await poll();
    client.user.clearActivity = async () => { throw new Error('fail'); };
    await assert.rejects(poll(offline), /fail/);
    client.user.clearActivity = good.clearActivity;
    await poll(offline);
    await poll(offline);
    await poll();
    assert.equal(logs, 1);
    assert.equal(events.length, 3);
    assert.equal(events[1], 'clear');
});

test('in-flight set finishes before clear, new client has an independent queue', async () => {
    let release;
    client.user.setActivity = () => new Promise(resolve => { release = resolve; });
    const first = poll();
    await new Promise(resolve => setImmediate(resolve));
    const clear = poll(offline);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, []);
    release();
    await Promise.all([first,clear]);
    assert.deepEqual(events,['clear']);
    client = { user: { async clearActivity() { events.push('new'); } } };
    await poll(offline);
    await poll(offline);
    assert.deepEqual(events,['clear','new']);
});

test('MPC numeric fields preserve subsecond boundaries and positive rate', async t => {
    t.mock.method(axios, 'get', async () => ({ data:
        '<p id="position">49999</p><p id="duration">100000</p><p id="speed">1.5x</p>' }));
    const s = await require('../mpc').getMpcStatus({});
    assert.deepEqual([s.position, s.duration, s.playbackRate], [49.999, 100, 1.5]);
});

test('fast playback limits routine corrections without suppressing seeks', async () => {
    for (let i = 0; i < 6; i++) {
        await poll({ playbackRate: 2, position: 2 * i });
        now += 1000;
    }
    assert.equal(events.length, 5);
    await poll({ playbackRate: 2, position: 29 });
    assert.equal(events.length, 6);
    now += 21000;
    await poll({ playbackRate: 2, position: 71, duration: 200 });
    assert.equal(events.length, 7);
});

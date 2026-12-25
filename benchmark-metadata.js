// Offline labelled cases by default. --live only sends these public titles,
// never names or paths from the user's collection.
const { rankTmdb, chooseAnime, chooseAliases, safeAlternative, normalize } = require('./resolver');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const movies = [
    ['The Batman', 2022, [[268,'Batman',1989],[414906,'The Batman',2022]],414906],
    ['Dune', 1984, [[438631,'Dune',2021],[841,'Dune',1984]],841],
    ['Dune', 2021, [[841,'Dune',1984],[438631,'Dune',2021]],438631],
    ['Dune', null, [[841,'Dune',1984],[438631,'Dune',2021]],null],
    ['Batman Begins', 2005, [[155,'The Dark Knight',2008],[272,'Batman Begins',2005]],272],
    ['Disaster Movie', 2008, [[13805,'Disaster Movie',2008]],13805],
    ['Film missing', 2020, [[841,'Dune',1984]],null]
];
const anime = [
    [42310,'ONA','Cyberpunk: Edgerunners','Cyberpunk: Edgerunners','2022-09-13'],
    [61990,'ONA','Cyberpunk: Edgerunners 2','Cyberpunk: Edgerunners 2','2026-10-20'],
    [9790,'MOVIE','Sora no Otoshimono: Tokeijikake no Angeloid',"Heaven's Lost Property the Movie: The Angeloid of Clockwork",'2011-06-25'],
    [12783,'MOVIE','Sora no Otoshimono Final: Eien no Watashi no Torikago',"Heaven's Lost Property Final – The Movie: Eternally My Master",'2014-04-26'],
    [51958,'TV','Kono Subarashii Sekai ni Bakuen wo!', 'KONOSUBA – An Explosion on This Wonderful World!', '2023-04-06']
].map(([idMal,format,romaji,english,date]) => {
    const [year, month, day] = date.split('-').map(Number);
    return { idMal, format, title: { romaji, english }, startDate: { year, month, day } };
});
const cases = [
    ['Cyberpunk Edgerunners', 'tv', 1, '2022-09-13', 42310, 105248],
    ['Cyberpunk Edgerunners', 'tv', 2, '2026-10-20', 61990, 105248],
    ['Sora no Otoshimono The Angeloid of Clockwork', 'movie', 1, '2011-06-25', 9790, 95170],
    ['Sora no Otoshimono Eternal My Master', 'movie', 1, '2014-04-27', 12783, 246464],
    ['KonoSuba - An Explosion on This Wonderful World!', 'tv', 1, '2023-04-06', 51958, 203040]
];
let passed = 0, total = 0;
function check(name, actual, expected) {
    total++;
    if (actual === expected) passed++;
    else console.error('Mismatch:', name, 'got', actual, 'expected', expected);
}

function offline() {
    for (const [query, year, entries, expected] of movies) {
        const rows = entries.map(([id, title, date]) => ({ id, title, release_date: date + '-01-01' }));
        check(query + ' ' + year, rankTmdb(rows, { query, year, type: 'movie' }).media?.id ?? null, expected);
    }
    for (const [title,type,season,date,expected] of cases) {
        const standard = anime.find(a => a.idMal === expected).title.english;
        const queries = [title, standard.replace(/ 2$/, '')];
        check(title, chooseAnime(anime, { queries, date, type, season })?.idMal, expected);
    }
    check('Wrong format', chooseAnime(anime, { queries: ['Cyberpunk Edgerunners'], date: '2022-09-13', type: 'movie' }), null);
    check('Unsafe alternative', safeAlternative('Saibāpanku Edjirannāzu'), null);
    check('English alias', chooseAliases(anime, 'Sora no Otoshimono: Tokeijikake no Angeloid', 'movie', 1, 2011)[0], anime[2].title.english);
    console.log('Offline labelled cases:', passed + '/' + total, '| Network requests: 0');
}

// This audit checks existing records, not independent ground truth for unknown IDs.
function auditLibrary(roots) {
    if (!roots.length) roots.push('/mnt/External/Not Watched', '/mnt/External/Videos');
    let caches = 0, records = 0, missing = 0, rejected = 0, errors = 0, known = 0, conflicts = 0;
    const unique = new Set(), visited = new Set();
    function walk(dir) {
        const full = path.resolve(dir);
        if (visited.has(full)) return;
        visited.add(full);
        for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
            if (file.isSymbolicLink() || file.name.startsWith('.')) continue;
            const location = path.join(dir, file.name);
            try {
                if (file.isDirectory()) walk(location);
                if (!file.isFile() || file.name !== 'rpc_cache.json') continue;
                const data = JSON.parse(fs.readFileSync(location, 'utf8'));
                caches++;
                for (const entry of Object.values(data)) {
                    records++;
                    if (entry?.romajiTitle && !safeAlternative(entry.romajiTitle)) rejected++;
                    const parts = entry?.tmdbUrl?.match(/\/(tv|movie)\/(\d+)/);
                    const id = entry?.idtmdb || parts?.[2];
                    if (!id) { missing++; continue; }
                    unique.add((parts?.[1] || '?') + '/' + id);
                    const key = normalize(entry.debugInfo?.cleanTitle);
                    const ref = cases.find(([title]) => normalize(title) === key);
                    if (!ref) continue;
                    known++;
                    if (+id !== ref[5] || (parts && parts[1] !== ref[1])) conflicts++;
                }
            } catch (err) {
                errors++;
                console.warn('Cache or directory unreadable:', location, err.code || err.name);
            }
        }
    }
    for (const root of roots) walk(root);
    console.log('Cache files:', caches, '| Records:', records, '| Distinct TMDb type/ID:', unique.size);
    console.log('Missing IDs:', missing, '| Rejected TMDb alternatives:', rejected);
    console.log('Records with reference:', known, '| TMDb conflicts:', conflicts, '| Read errors:', errors);
    if (errors || conflicts || !caches) process.exitCode = 1;
}

async function live() {
    const { fetchMetadata } = require('./metadata');
    const { getTmdbToken } = require('./tmdb');
    const token = getTmdbToken(require('./config.json'));
    if (!token) throw new Error('TMDb token missing');
    const config = { personal_tmdb_token: token, autoPoster: true, romajiTitle: true };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-metadata-'));
    let requests = 0, hits = 0;
    const axios = require('axios');
    const counter = axios.interceptors.request.use(request => { requests++; return request; });
    try {
        for (const [title,type,season,,mal,tmdb] of cases) {
            const folder = path.join(root, String(mal));
            fs.mkdirSync(folder);
            const file = title + (type === 'tv' ? ' S0' + season + 'E01' : '') + '.mkv';
            const load = () => fetchMetadata(null, null, null, path.join(folder,file), file, config);
            const result = await load();
            const cached = await load();
            const hit = cached.source?.startsWith('[CACHE]');
            if (hit) hits++;
            const record = path.join(folder, 'rpc_cache.json');
            const entry = fs.existsSync(record) && Object.values(JSON.parse(fs.readFileSync(record, 'utf8')))[0];
            console.log(title, '→', result.showTitle, result.anilistMatchMode, result.mediaUrl);
            check(title + ' TMDb', entry?.tmdbUrl, 'https://www.themoviedb.org/' + type + '/' + tmdb);
            check(title + ' MAL', result.mediaUrl, 'https://myanimelist.net/anime/' + mal);
            check(title + ' repeat', hit && cached.showTitle === result.showTitle, true);
        }
        console.log('Live checks:', passed + '/' + total, '| Cache hits:', hits, '| API requests:', requests);
    } finally {
        axios.interceptors.request.eject(counter);
        fs.rmSync(root, { recursive: true, force: true });
    }
}

(async () => {
    const args = process.argv.slice(2);
    if (args.includes('--library')) auditLibrary(args.filter(s => !s.startsWith('--')));
    else if (args.includes('--live')) await live();
    else offline();
    if (passed !== total) process.exitCode = 1;
})().catch(err => { console.error(err.code || err.message); process.exitCode = 1; });

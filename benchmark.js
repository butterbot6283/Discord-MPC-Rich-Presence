const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseMedia } = require('./parser');
const config = require('./config.json');

const referencePath = path.join(__dirname, '.parser-reference.json');
const reference = fs.existsSync(referencePath) ? JSON.parse(fs.readFileSync(referencePath, 'utf8')) : {};
const args = process.argv.slice(2);
const roots = args.filter(arg => !arg.startsWith('--'));
if (!roots.length) roots.push('/mnt/External/Not Watched', '/mnt/External/Videos');
const totals = { tv: 0, movie: 0, extra: 0, unknown: 0 };
let count = 0, checked = 0, exact = 0, first = 0, tv = 0, multi = 0, errors = 0;
const visited = new Set();

async function scan(dir) {
    const resolved = path.resolve(dir);
    if (visited.has(resolved)) return;
    visited.add(resolved);
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
        errors++;
        console.error('Cannot scan', dir, err.code);
        return;
    }
    const titles = entries.filter(e => /^titles(?:_s\d+)?\.txt$/i.test(e.name));
    const season = titles.length === 1 && titles[0].name.match(/_s(\d+)/i);
    for (const entry of entries) {
        const name = entry.name;
        const filePath = path.join(dir, name);
        if (name.startsWith('.') || entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
            await scan(filePath);
            continue;
        }
        if (!entry.isFile() || !/\.(mkv|mp4|m4v|avi|ts|m2ts|webm|flv|wmv|mov|mpg|mpeg|ogm|vob|rmvb|3gp|divx)$/i.test(name)) continue;
        count++;
        const p = await parseMedia(name, { filePath, config, forcedSeason: season ? Number(season[1]) : null });
        totals[p.mediaType]++;
        if (p.multiEpisode) multi++;
        const id = createHash('sha256').update(path.basename(dir) + '/' + name).digest('hex').slice(0, 24);
        const expected = reference[id];
        const actual = p.mediaType === 'tv' ? ['tv', p.season, ...p.episodes] : [p.mediaType];
        if (args.includes('--verbose')) console.log(name, '=>', p.title, actual, p.source);
        if (!expected) {
            if (args.includes('--unlabelled')) console.log('Unlabelled:', name, actual);
            continue;
        }
        checked++;
        if (expected[0] === 'tv') {
            tv++;
            if (p.episode === expected[2]) first++;
        }
        if (JSON.stringify(actual) === JSON.stringify(expected)) exact++;
        else console.log('Mismatch:', name, 'expected', expected, 'received', actual);
    }
}

(async () => {
    for (const root of roots) await scan(root);
    console.log('Offline filename benchmark (no network, FFprobe or cache writes)');
    console.log('Videos:', count, totals, 'multi-episode:', multi);
    console.log('First episode:', first + '/' + tv, 'Type + season + episode list:', exact + '/' + checked);
    console.log('Unlabelled:', count - checked, 'Directory errors:', errors);
    if (errors || !count || exact !== checked) process.exitCode = 1;
})().catch(err => { console.error(err.message); process.exitCode = 1; });

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { parseMedia } = require('../parser');
const { fetchMetadata } = require('../metadata');

const cases = [
    ['01 - Mushoku Tensei： Jobless Reincarnation Season 3 - Episode 01 [Bahasa Indonesia].mkv',
        'Mushoku Tensei: Jobless Reincarnation', 3, [1]],
    ['12 - Example： Story Season 3 - Episode 12 [Bahasa Indonesia].mkv', 'Example: Story', 3, [12]],
    ['86 - Eighty Six Season 1 - Episode 02.mkv', '86 - Eighty Six', 1, [2]],
    ['[Group] Show - 005.mkv', 'Show', 1, [5]],
    ['[Group] Show 05v2 [720p].mkv', 'Show', 1, [5]],
    ['Series.S00E05.mkv', 'Series', 0, [5]],
    ['Series.2x05.mp4', 'Series', 2, [5]],
    ['Series Season 3 Episode 5.mkv', 'Series', 3, [5]],
    ['Show.S02E03E04.mkv', 'Show', 2, [3, 4]],
    ['Show.S02E03-E05.mkv', 'Show', 2, [3, 4, 5]],
    ['[Group] Series Book 3 - 01-02.mkv', 'Series', 3, [1, 2]],
    ['[Group]_Show_Ep11_(863E167A).mkv', 'Show', 1, [11]],
    ['[Group] Show (2009) - 125.mkv', 'Show', 1, [125]],
    ['[Group] Show - 12 END [1080p].mkv', 'Show', 1, [12]],
    ['Series OVA E02.mkv', 'Series', 0, [2]],
    ['[S2.Ep10] Episode name.mp4', 'Series', 2, [10], { filePath: path.join('Series','Buku 2','file.mp4') }],
    ['01.mkv', 'Series', 3, [1], { filePath: path.join('Series','Season 3','01.mkv') }],
    ['untitled.mkv', 'Series', 4, [7], { embeddedTitle: 'Series S04E07 Title' }],
    ['Series S01E03.mkv', 'Series', 2, [3], { forcedSeason: 2, embeddedTitle: 'Other S09E99' }]
];
for (const [file, title, season, episodes, opts] of cases) {
    test(file, async () => {
        const p = await parseMedia(file, opts);
        assert.deepEqual([p.title, p.season, p.episodes, p.mediaType], [title, season, episodes, 'tv']);
    });
}

test('a movie year is not a season or an episode', async () => {
    for (const file of ['Title.2019.1080p.mkv', '1917.2019.mkv', 'Apollo.13.1995.mkv']) {
        const p = await parseMedia(file);
        assert.equal(p.mediaType, 'movie');
        assert.deepEqual(p.episodes, []);
    }
});
test('extras do not use numbered episode metadata', async () => {
    for (const tag of ['NCOP','NCED','Trailer','PV','Extras']) {
        const raw = 'Title - ' + tag + ' - 01.mkv';
        const p = await parseMedia(raw);
        assert.equal(p.isExtra, true);
        assert.equal(p.episode, null);
        const result = await fetchMetadata(null, null, null, null,
            { raw, local: { media: p } }, { personal_tmdb_token: 'dummy' });
        assert.equal(result.source, 'Not Found');
    }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const axios = require('axios');
const { safeAlternative, rankTmdb, chooseAnime, chooseAliases } = require('../resolver');
const { fetchMetadata } = require('../metadata');
const { fetchTmdbDetails, searchAnime } = require('../tmdb');

const entry = { format: 'ONA', title: { english: 'Series', romaji: 'Series Two' },
    idMal: 12, startDate: { year: 2021, month: 1, day: 1 } };

test('reject accented TMDb alternatives including decomposed macrons', () => {
    for (const title of ['Saibāpanku Edjirannāzu', 'O\u0304kami', 'Tōkyō', 'Shônen', '']) {
        assert.equal(safeAlternative(title), null);
    }
    assert.equal(safeAlternative('Ookami'), 'Ookami');
});

test('TMDb chooses the right remake, rejects ties, bad years and unavailable seasons', () => {
    const rows = [{id: 7,title: 'Film',release_date:'1980-01-01'}, {id: 8,title: 'Film',release_date:'2001-02-03'}];
    const options = { query: 'Film', type: 'movie' };
    assert.equal(rankTmdb(rows, options).media, null);
    assert.equal(rankTmdb(rows, { ...options, year: 2001 }).media.id, 8);
    assert.equal(rankTmdb(rows, { ...options, year: 2022 }).media, null);
    assert.equal(rankTmdb([{ id:1, name:'Film', number_of_seasons:1 }], { query:'Film', type:'tv', season:2 }).media, null);
});

test('allow ONA and strong adjacent dates, reject weak or ambiguous matches', () => {
    const options = { queries:['Series'], date:'2021-01-01', season:2, type:'tv' };
    assert.equal(chooseAnime([entry], options).matchMode, 'date-exact');
    assert.equal(chooseAnime([entry], {...options,date:'2020-12-31'}).matchMode, 'date-adjacent');
    assert.equal(chooseAnime([entry], {...options,date:'2020-12-30'}), null);
    assert.equal(chooseAnime([entry], {...options,queries:['Unrelated']}), null);
    assert.equal(chooseAnime([entry, {...entry,idMal:99}], options), null);
    assert.equal(chooseAnime([{...entry,format:'OVA'}],options),null);
    assert.equal(chooseAnime([{...entry,format:'OVA'}],{...options,season:0}).idMal,12);
});

test('mixed romaji series name and translated subtitle must agree', () => {
    const movie = { ...entry, format:'MOVIE', title:{romaji:'Hoshi no Tabi: Shiro', english:'Star Travels: White Castle'} };
    assert.equal(chooseAliases([movie], 'Hoshi no Tabi White Castle', 'movie', 1)[0], movie.title.english);
    assert.deepEqual(chooseAliases([movie], 'Hoshi no Tabi Black Forest', 'movie', 1), []);
});

test('fresh and cached unsafe transliterations preserve standard title when AniList fails', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-resolver-'));
    t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
    const file = path.join(dir,'Example.2019.mkv');
    const config = { romajiTitle:true,autoPoster:true,personal_tmdb_token:'dummy' };
    t.mock.method(axios,'post',async () => { throw Object.assign(new Error(),{code:'ETIMEDOUT'}); });
    t.mock.method(axios,'get',async () => ({data:{ title:'Example', original_language:'en',release_date:'2019-03-04',
        alternative_titles:{titles:[{iso_3166_1:'JP',type:'Romaji',title:'Exāmple'}]} }}));
    const load = () => fetchMetadata('123',null,null,file,'Example.2019.mkv',config);
    assert.equal((await load()).showTitle,'Example');
    const cache = path.join(dir,'rpc_cache.json');
    const saved = JSON.parse(fs.readFileSync(cache));
    assert.equal(saved.Example.romajiTitle,null);
    saved.Example.romajiTitle = 'Exāmple';
    fs.writeFileSync(cache,JSON.stringify(saved));
    const again = await load();
    assert.match(again.source,/CACHE/);
    assert.equal(again.showTitle,'Example');
    assert.equal(again.titleSourceDebug,'tmdb');
    assert.match(again.debugInfo.apiErrors[0],/ETIMEDOUT/);
});

test('English-language TMDb with Japanese transliteration can resolve ONA by season',async t=>{
    t.mock.method(axios,'get',async url => ({data:url.includes('/season/') ?
        {episodes:[{episode_number:1,air_date:'2021-01-01',name:'Pilot'}]} :
        { name:'Series', original_language:'en',alternative_titles:{results:[{iso_3166_1:'JP',type:'Romaji',title:'Sērīzu'}]} }}));
    t.mock.method(axios,'post',async () => ({data:{data:{Page:{media:[entry]}}}}));
    const r=await fetchTmdbDetails(7,'tv',{romajiTitle:true},2,1,null,null,'dummy','Series',{apiErrors:[]});
    assert.equal(r.anilistIdMal,12);
    assert.equal(r.anilistTitle,'Series Two');
    assert.equal(r.romajiTitle,null);
});

test('AniList rate limiting pauses additional searches', async t=>{
    const post=t.mock.method(axios,'post',async()=>{throw Object.assign(new Error(),{response:{status:429,headers:{'retry-after':'20'}}});});
    await assert.rejects(searchAnime('First query'), /429/);
    await assert.rejects(searchAnime('Second query'), /cooldown/);
    assert.equal(post.mock.callCount(),1);
});

test('an explicit mal.txt ID takes priority over a different cached season mapping', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-mal-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'Manual S02E01.mkv');
    fs.writeFileSync(path.join(dir, 'rpc_cache.json'), JSON.stringify({
        Manual: { configState:'ok-GRP:false-TVFILE:false', posterCacheVersion:2,
            idtmdb:123, originalLanguage:'ja', tmdbUrl:'https://www.themoviedb.org/tv/123',
            showTitle:'Standard', seasonTitles:{2:{title:'Old',idMal:123,source:'anilist'}},
            episodes:{ S2E1:{tmdbEpisodeTitle:'Episode'} } }
    }));
    const post = t.mock.method(axios, 'post', async (_, body) => {
        assert.equal(body.variables.idMal, 900);
        return { data:{ data:{ Media:{idMal:900,title:{romaji:'Manual Override'}} } } };
    });
    const load = romajiTitle => fetchMetadata('123',null,'900',file,path.basename(file),
        {dont:'ok',autoPoster:true,romajiTitle,personal_tmdb_token:'dummy'});
    assert.equal((await load(true)).showTitle,'Manual Override');
    assert.equal((await load(true)).mediaUrl,'https://myanimelist.net/anime/900');
    assert.equal((await load(false)).showTitle,'Standard');
    assert.equal(post.mock.callCount(),1);
});

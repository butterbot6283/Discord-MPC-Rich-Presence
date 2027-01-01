const path = require('node:path');
const { cleanName, metadataName, parseSeasonEpisode } = require('./utils');

const seasonPattern = /\b(?:S|Season|Book|Buku)\s*(\d{1,3})\b/i;
const explicitPattern = /\b(?:S(?:eason)?\s*(\d+)\s*[- ._]*E(?:p(?:isode)?)?\s*|([0-9]{1,2})x)(\d{1,4})(?=\b|E\d|v\d)/i;
const noise = /\b(?:BD|DVD|BDRip|BluRay|WEB[- ]?DL|AV1|HEVC|x26[45]|\d{3,4}p|10bit)\b/i;
const tidy = s => s.replace(/\[[^\]]*\]/g, ' ').replace(/[._()]+/g, ' ')
    .replace(/\s+/g, ' ').replace(/\s*-\s*$/, '').trim();

function folderInfo(filePath) {
    if (!filePath) return {};
    const dir = path.dirname(filePath);
    const folder = tidy(path.basename(dir));
    const match = folder.match(seasonPattern);
    const base = match ? folder.slice(0, match.index).trim() : folder;
    const title = tidy(base || path.basename(path.dirname(dir))).split(noise)[0].trim();
    return { season: match ? Number(match[1]) : null, title };
}

// Keep old keys readable when the new parser extracts a more precise title.
function legacyTitle(cleanedName) {
    const rawTitle = cleanedName.replace(/\.+[a-zA-Z0-9]+$/, '');
    let cleanTitle = rawTitle.replace(/\[.*?\]/g, '');
    const yearMatch = cleanTitle.match(/\b(19\d{2}|20\d{2})\b/);
    if (yearMatch) cleanTitle = cleanTitle.substring(0, yearMatch.index).trim();
    cleanTitle = cleanTitle
        .replace(/[_\-\s]+(?:S\d+E\d+|Season|Book|Part|Episode|Ep|E)\s*\d+.*/i, '')
        .replace(/[_\-\s]*[_\-]+[_\-\d\s]+$/, '')
        .replace(/S\d+E\d+.*/i, '')
        .replace(/(?:Season|Book|Part|Episode|Ep)\s*\d+.*/i, '')
        .replace(/\bE\d{1,4}\b.*/i, '')
        .replace(/\b(BD|DVD|HD|Dub Indonesia|Dubbed|Dub|Sub|Raw|OVA|ONA|NC|Creditless)\b/gi, '')
        .replace(/[\._\-\(\)\[\]]/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    return cleanTitle;
}

function expand(first, last) {
    if (!Number.isInteger(first)) return [];
    if (!last || last <= first || last - first > 30) return [first];
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

async function parseMedia(raw, { filePath, embeddedTitle, config = {}, forcedSeason = null } = {}) {
    const { filenameParse } = await import('@ctrl/video-filename-parser');
    const cleaned = cleanName(metadataName(raw), config);
    const stem = raw.replace(/\.[a-z0-9]{2,5}$/i, '');
    const plain = stem.replace(/[._]/g, ' ');
    const folder = folderInfo(filePath);
    const legacy = legacyTitle(cleaned);
    const extra = /\b(NCOP|NCED|creditless|trailer|PV|extras?)\b/i.exec(plain);
    const special = /\b(OVA|OAD|specials?)\b/i.exec(plain);
    const explicit = plain.match(explicitPattern);
    const embedded = embeddedTitle?.match(explicitPattern);
    const yearMatch = [...plain.matchAll(/\b(?:19|20)\d{2}\b/g)].find(m => tidy(plain.slice(0, m.index)));
    const year = yearMatch && yearMatch.index > 0 ? yearMatch[0] : null;
    const book = plain.match(seasonPattern);
    const normalized = tidy(cleaned.replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/\([\da-f]{8}\)/ig, '').replace(/\([^)]*(?:\d{3,4}p|BD|AV1|HEVC)[^)]*\)/ig, '')).replace(/\s+END$/i, '');
    // The library's TV mode can interpret a release year as season + episode.
    // Explicit markers and filenames with usable embedded tags take precedence.
    const custom = parseSeasonEpisode(cleaned);
    const numbered = normalized.match(/(?:^|\s)(\d{1,3})(?:-(\d{1,3}))?(?:v\d+)?$/i);
    const epTag = plain.match(/\bEp(?:isode)?\s*(\d{1,4})\b/i);
    const range = plain.match(/\b(\d{1,3})-(\d{1,3})\b/);
    const numericOnly = /^\d{1,3}(?:-\d{1,3})?$/.test(normalized);
    let episode = explicit ? +explicit[3] : epTag ? +epTag[1] : custom.episode;
    let season = explicit ? +(explicit[1] || explicit[2]) : book ? +book[1] : folder.season;
    let source = episode != null ? 'filename' : 'unknown';
    let prefix;
    if (explicit) prefix = tidy(plain.slice(0, explicit.index).replace(/\[$/, ''));
    else if (epTag) prefix = tidy(plain.slice(0, epTag.index));
    // Downloads can repeat the episode number before the series title.
    // Only remove a matching index, preserving numbers that belong to titles.
    if (prefix && (explicit || epTag)) {
        const index = prefix.match(/^(\d{1,4})\s+-\s+(.+)$/);
        if (index && Number(index[1]) === episode) prefix = index[2];
        prefix = prefix.replace(/：/g, ':');
    }
    if (episode == null && embedded) {
        episode = +embedded[3];
        season ??= +(embedded[1] || embedded[2]);
        source = 'ffprobe';
    }
    if (embedded && episode === +embedded[3]) season ??= +(embedded[1] || embedded[2]);
    const hasContext = book || folder.season != null || forcedSeason != null || /^\[/.test(raw)
        || /\[\d{3,4}p\]/i.test(raw) || numericOnly || special;

    let tv;
    if (!extra && !year && episode == null && !numericOnly) {
        for (const input of [normalized, raw]) {
            const candidate = filenameParse(input, true);
            if (!candidate.episodeNumbers?.length || (!hasContext && !candidate.seasons?.length)) continue;
            if (!hasContext && numbered) continue;
            if (numbered && +numbered[1] !== candidate.episodeNumbers[0]) continue;
            tv = candidate;
            episode = tv.episodeNumbers[0];
            season ??= tv.seasons?.[0];
            source = 'npm-tv';
            break;
        }
    }
    if (!extra && !year && episode == null && numbered && hasContext) {
        episode = +numbered[1];
        source = 'numbered';
    }
    if (extra) {
        episode = null;
        source = 'extra';
    }
    const isSeries = episode != null || forcedSeason != null || !!book || !!special;
    const movie = !isSeries && !extra ? filenameParse(raw, false) : null;
    const film = movie && String(movie.year) === year ? movie
        : movie && year ? filenameParse(normalized, false) : null;
    if (episode != null && numbered && +numbered[1] === episode && !prefix) {
        prefix = tidy(normalized.slice(0, numbered.index));
    }
    let title = legacy;
    if (extra) title = tidy(plain.slice(0, extra.index));
    else if ((explicit && !prefix) || numericOnly) title = folder.title || '';
    else if (prefix && !year) title = prefix;
    else if (tv?.title) title = tidy(tv.title);
    else if (year && film?.title && String(film.year) === year) {
        const candidate = tidy(film.title);
        if (candidate && (!legacy || candidate.toLowerCase() === legacy.toLowerCase())) {
            title = candidate;
            source = 'npm-movie';
        }
    }
    if (year && !title) title = tidy(plain.slice(0, yearMatch.index));
    if (episode != null && embedded && +embedded[3] === episode && (!title || numericOnly || source === 'ffprobe' || (explicit && !prefix))) {
        title = tidy(embeddedTitle.slice(0, embedded.index)) || title;
    }
    if (isSeries && !extra) {
        title = tidy(title.split(seasonPattern)[0].replace(/\b(?:OVA|OAD)\s*$/i, ''));
        if ((book || folder.season != null) && folder.title && title && folder.title.toLowerCase().endsWith(title.toLowerCase())) title = folder.title;
    }
    if (!title && !numericOnly && !explicit) title = normalized;
    if (isSeries) season = forcedSeason ?? season ?? (special ? 0 : 1);
    const multi = plain.match(/(?:E\d{1,4})(?:-?E|-)(\d{1,4})\b/i);
    const last = multi ? +multi[1] : range && +range[1] === episode ? +range[2] : null;
    const episodes = expand(episode, last);
    const mediaType = extra ? 'extra' : isSeries ? 'tv' : year || /\s-\s/.test(plain) ? 'movie' : 'unknown';
    return { title, legacyTitle: legacy, year, mediaType, season: mediaType === 'tv' ? season : null,
        episode, episodes, multiEpisode: episodes.length > 1, source,
        isSpecial: !extra && (season === 0 || !!special), isExtra: !!extra,
        absoluteEpisode: !explicit && !book && !embedded ? episode : null };
}

module.exports = { parseMedia, legacyTitle };

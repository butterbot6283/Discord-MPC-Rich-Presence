// Match only on normalized copies. Display titles keep their original spelling.
function normalize(value) {
    return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '')
        .toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim().replace(/\bwo\b/g, 'o');
}

function safeAlternative(title) {
    if (typeof title !== 'string' || !title.trim()) return null;
    // Reject transliterations with macrons, circumflexes or other combining marks.
    return /\p{M}/u.test(title.normalize('NFD')) || !/[a-z]/i.test(title) ? null : title.trim();
}

function similarity(a, b) {
    const left = normalize(a), right = normalize(b);
    if (!left || !right) return 0;
    if (left === right || left.replaceAll(' ', '') === right.replaceAll(' ', '')) return 1;
    const l = new Set(left.split(' ')), r = new Set(right.split(' '));
    const common = [...l].filter(word => r.has(word)).length;
    return 2 * common / (l.size + r.size);
}

function affinity(queries, names) {
    let best = 0;
    for (const q of queries) for (const name of names) best = Math.max(best, similarity(q, name));
    return best;
}

function rankTmdb(rows, { query, year, type, preferred = type, season, aliases = [] }) {
    const ranked = [];
    for (const row of rows) {
        if (!row.id || (row.media_type && row.media_type !== type)) continue;
        const names = [row.name, row.title, row.original_title, row.original_name, ...(row.aliases || [])].filter(Boolean);
        const title = affinity([query, ...aliases], names);
        const date = row.first_air_date || row.release_date;
        const delta = date && year ? +year - Number(date.slice(0, 4)) : null;
        const laterSeason = type === 'tv' && season > 1;
        if (title < 0.68 || (delta != null && Math.abs(delta) > 1 && !(laterSeason && delta > 0))) continue;
        if (type === 'tv' && row.number_of_seasons && season > row.number_of_seasons) continue;
        const score = 70 * title + (type === preferred ? 10 : 0)
            + (delta == null ? 10 : delta === 0 ? 15 : 6)
            + (type === 'tv' && row.number_of_seasons && season ? 5 : 0);
        ranked.push({ row, score: Math.round(score), title });
    }
    ranked.sort((a, b) => b.score - a.score);
    const [first, second] = ranked;
    const ambiguous = second && first.score - second.score < 5;
    return { media: first && first.score >= 76 && !ambiguous ? first.row : null,
        score: first?.score || 0, ambiguous: Boolean(ambiguous) };
}

function compatible(format, type, season) {
    if (type === 'movie') return format === 'MOVIE';
    if (season === 0) return ['OVA','ONA','SPECIAL','TV_SPECIAL'].includes(format);
    return ['TV','TV_SHORT','ONA'].includes(format);
}

function animeNames(item) {
    return [...new Set([item.title?.english, item.title?.romaji, item.title?.native,
        ...(item.synonyms || [])].filter(Boolean))];
}

function chooseAnime(rows, { queries, date, type, season }) {
    const matches = [];
    for (const row of rows) {
        if (!row.title?.romaji || !compatible(row.format, type, season)) continue;
        const { year, month, day } = row.startDate || {};
        if (!year || !month || !day) continue;
        const days = Math.abs(Date.UTC(year, month - 1, day) - Date.parse(date)) / 86400000;
        const score = affinity(queries, animeNames(row));
        if (!(days === 0 && score >= 0.55 || days === 1 && score >= 0.9)) continue;
        matches.push({ row, days, score: score - days * 0.15 });
    }
    matches.sort((a, b) => b.score - a.score);
    if (!matches.length || matches[1] && matches[0].score - matches[1].score < 0.08) return null;
    const { row, days } = matches[0];
    return { title: row.title.romaji, idMal: row.idMal || null, format: row.format,
        error: null, matchMode: days ? 'date-adjacent' : 'date-exact' };
}

function animeQueries(title, standard, native) {
    const words = title.split(/\s+/);
    const shorter = words.length >= 5 ? words.slice(0, 3).join(' ') : null;
    return [...new Set([title, standard, native, shorter].filter(Boolean))];
}

// A release may combine the Japanese series name and an English subtitle.
// Require both pieces on the same entry, with at least two words per side.
function mixedTitle(title, row) {
    const words = normalize(title).split(' ');
    const romaji = normalize(row.title?.romaji);
    const english = normalize(row.title?.english);
    for (let split = 2; split <= words.length - 2; split++) {
        const prefix = words.slice(0, split).join(' ');
        const suffix = words.slice(split).join(' ');
        if (romaji.startsWith(prefix + ' ') && english.endsWith(' ' + suffix)) return true;
    }
    return false;
}

function chooseAliases(rows, title, type, season, year) {
    const ranked = rows.filter(m => compatible(m.format, type, season) &&
        (!year || !m.startDate?.year || Math.abs(year - m.startDate.year) <= 1 || season > 1))
        .map(row => ({ row, score: mixedTitle(title, row) ? 1 : affinity([title], animeNames(row)) }))
        .sort((a, b) => b.score - a.score);
    if (!ranked[0] || ranked[0].score < 0.85 || ranked[1] && ranked[0].score - ranked[1].score < 0.08) return [];
    return animeNames(ranked[0].row).filter(n => normalize(n) !== normalize(title)).slice(0, 3);
}

module.exports = { safeAlternative, rankTmdb, chooseAnime, chooseAliases, animeQueries, normalize };

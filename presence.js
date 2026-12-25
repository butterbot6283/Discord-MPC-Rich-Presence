// presence.js
const fs = require('fs');
const path = require('path');
const mpc = require('./mpc');
const { resolvePoster } = require('./poster');
const { createDelivery } = require('./delivery');
const { buildPayload, resetTimestamps } = require('./payload');
const logger = require('./logger');
const { fetchMetadata, fetchTitles } = require('./metadata');
const { parseMedia } = require('./parser');

const configPath = path.join(__dirname, 'config.json');
let config = {};

const loadConfig = () => {
    try {
        const next = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (!next || typeof next !== 'object' || Array.isArray(next)) throw new TypeError();
        return next;
    } catch (err) {
        console.warn('Keeping last valid config', err.code || err.name);
    }
    return config;
};
config = loadConfig();

let pending = null;
let mediaKey = null;
let lastMpcStatus = null;

let cachedPosters = [], currentPosterIndex = 0, lastSlideshowTick = 0;
let currentCustomImageIndex = 0;
let cachedShowTitle = null, cachedApiEpisodeTitle = null, cachedPosterSource = null, cachedMediaUrl = null, cachedTitleSourceDebug = 'none', cachedAnilistMatchMode = null, cachedTmdbReleaseDate = null, cachedPosterDebug = null, cachedTmdbTagline = null, cachedMediaType = null;
let lastFetchedFileName = null, lastTmdbId = null, lastConfigTmdbId = null, lastAutoTrigger = null;
let lastFetchedTitlesFileName = null, cachedFetchedTitles = null;

let currentWatchedFolder = null;
let txtWatcher = null;
let txtWatchTimeout = null;

// Presence/metadata caches only. MPC's ffprobe and player-information caches
// are intentionally kept alive so a TXT/config change does not cause ffprobe
// or /info.html to run again unnecessarily.
const resetPresenceCaches = () => {
    cachedFetchedTitles = null;
    lastFetchedTitlesFileName = null;
    cachedPosters = []; currentPosterIndex = 0; currentCustomImageIndex = 0;
    cachedShowTitle = null; cachedAnilistMatchMode = null; cachedApiEpisodeTitle = null; cachedPosterSource = null; cachedPosterDebug = null; cachedMediaUrl = null; cachedTitleSourceDebug = 'none'; cachedTmdbReleaseDate = null; cachedTmdbTagline = null; cachedMediaType = null;
    lastFetchedFileName = null; lastTmdbId = null;
    lastConfigTmdbId = null; lastAutoTrigger = null;
};

let configTimeout = null;
let updateCallback = null;

function invalidate() {
    pending?.controller.abort();
    pending = null;
    mediaKey = null;
    resetPresenceCaches();
}

// Watching the directory also handles editors that replace the config inode.
const configWatcher = fs.watch(__dirname, (_, filename) => {
    if (filename && filename !== 'config.json') return;
    clearTimeout(configTimeout);
    configTimeout = setTimeout(() => {
        const next = loadConfig();
        const keys = new Set([...Object.keys(config), ...Object.keys(next)]);
        const changes = [...keys].filter(k => JSON.stringify(config[k]) !== JSON.stringify(next[k]));
        if (!changes.length) return;
        config = next;
        const visual = ['portraitPoster', 'customText', 'customBigText', 'customImage', 'randomPoster', 'slideshowInterval'];
        const reload = changes.some(k => !visual.includes(k));
        logger.logConfigChanged(changes, reload);
        if (reload) invalidate();
        const portraitOnly = changes.length === 1 && changes[0] === 'portraitPoster';
        if (pending && !reload) pending.redraw = true;
        else updateCallback?.(portraitOnly ? lastMpcStatus : undefined);
    }, 500);
});
configWatcher.on('error', err => console.warn('Config watcher failed', err.code));
configWatcher.unref();

const setUpdateCallback = cb => { updateCallback = cb; };
const getConfig = () => config;

function watchVideoFolder(folder) {
    if (folder === currentWatchedFolder && txtWatcher) return;
    txtWatcher?.close();
    txtWatcher = null;
    clearTimeout(txtWatchTimeout);
    currentWatchedFolder = folder;
    if (!folder) return;
    try {
        txtWatcher = fs.watch(folder, (_, filename) => {
            if (filename && !/^(tmdb|titles(?:_s\d+)?|group|mal)\.txt$/i.test(filename)) return;
            logger.logTxtWatcherEvent(filename || 'TXT');
            clearTimeout(txtWatchTimeout);
            txtWatchTimeout = setTimeout(() => {
                if (folder !== currentWatchedFolder) return;
                invalidate();
                mpc.refreshTxtMetadata(folder);
                updateCallback?.();
            }, 200);
        });
        txtWatcher.on('error', err => {
            console.warn('TXT watcher failed', err.code);
            if (currentWatchedFolder === folder) watchVideoFolder(null);
        });
        txtWatcher.unref();
    } catch (err) {
        console.warn('TXT watcher unavailable', err.code);
    }
}

let owner, delivery, offline = false;

function resetPlayback() {
    invalidate();
    resetTimestamps();
    lastMpcStatus = null;
    watchVideoFolder(null);
    mpc.resetMpcCache();
}

function disconnect() {
    delivery?.close();
    delivery = owner = null;
    offline = false;
    logger.resetOfflineStatus();
    resetPlayback();
}

function selectEpisode(status, parsed) {
    if (parsed?.episodes?.length !== 2) return parsed;
    const second = status.duration > 0 && status.position >= status.duration / 2;
    return { ...parsed, episode: parsed.episodes[second ? 1 : 0] };
}

async function handleStatus(status, client) {
    if (!client?.user) return;
    if (owner !== client) {
        if (owner) disconnect();
        owner = client;
        delivery = createDelivery(client);
    }
    if (!status || status.isOffline || status.isError) {
        if (!offline) {
            offline = true;
            resetPlayback();
            if (status?.isError) logger.logMpcError(status.errorCode, status.errorMessage);
            else logger.logOffline();
        }
        await delivery.clear();
        return;
    }

    offline = false;
    logger.resetOfflineStatus();
    const sameFile = lastMpcStatus?.rawFileName === status.rawFileName &&
        lastMpcStatus?.filePath === status.filePath;
    const parsed = selectEpisode(status, status.parsed || (sameFile ? cachedFetchedTitles?.media : undefined));
    status = { ...status, parsed, sampledAt: status.sampledAt ?? Date.now() };
    lastMpcStatus = status;
    watchVideoFolder(status.filePath ? path.dirname(status.filePath) : null);
    const key = JSON.stringify([status.filePath || status.rawFileName, status.rawFileName,
        status.tmdbID, status.groupID, status.malID]);
    if (key !== mediaKey || (pending && status.isStopped !== pending.stopped) ||
        (parsed?.episodes?.length === 2 && cachedFetchedTitles && parsed.episode !== cachedFetchedTitles.media.episode)) {
        invalidate();
        mediaKey = key;
    }
    if (pending) {
        if (pending.sending) pending.redraw = true;
        return;
    }

    const job = { controller: new AbortController(), stopped: status.isStopped };
    pending = job;
    try {
        await updatePresence(status, delivery, job.controller.signal);
    } finally {
        if (pending === job) {
            pending = null;
            if (job.redraw) updateCallback?.(lastMpcStatus);
        }
    }
}

async function updatePresence(mpcStatus, session, signal) {
    if (!mpcStatus) return;

    let showTitle = null;
    const isNewMedia = (mpcStatus.rawFileName !== lastFetchedTitlesFileName);
    let fetchedEpisodeTitle = null;
    let fetchedReleaseDate = null;
    let forcedSeason = null;

    if (isNewMedia) {
        const base = mpcStatus.parsed || await parseMedia(mpcStatus.rawFileName, { config, filePath: mpcStatus.filePath });
        if (signal.aborted) return;
        const parsed = selectEpisode(lastMpcStatus, base);
        let titles = await fetchTitles(mpcStatus.rawFileName, mpcStatus.filePath || null, parsed);
        if (!titles.media) titles.media = parsed;
        if (signal.aborted) return;
        const selected = selectEpisode(lastMpcStatus, titles.media);
        if (selected.episode !== titles.media.episode) {
            titles = await fetchTitles(mpcStatus.rawFileName, mpcStatus.filePath || null, selected);
            if (signal.aborted) return;
        }
        lastMpcStatus.parsed = titles.media;
        cachedFetchedTitles = titles;
        fetchedEpisodeTitle = titles.episodeTitle;
        fetchedReleaseDate = titles.releaseDate;
        forcedSeason = titles.forcedSeason;
        lastFetchedTitlesFileName = mpcStatus.rawFileName;
    } else if (cachedFetchedTitles) {
        fetchedEpisodeTitle = cachedFetchedTitles.episodeTitle;
        fetchedReleaseDate = cachedFetchedTitles.releaseDate;
        forcedSeason = cachedFetchedTitles.forcedSeason;
    }

    const currentAutoTrigger = `${config.autoPoster}-${config.autoEpisode}-${config.autoDate}`;
    const needsFetch = isNewMedia || mpcStatus.rawFileName !== lastFetchedFileName ||
    mpcStatus.tmdbID !== lastTmdbId ||
    config.tmdb_id !== lastConfigTmdbId || currentAutoTrigger !== lastAutoTrigger;

    if (!mpcStatus.isStopped && needsFetch && (mpcStatus.tmdbID || config.tmdb_id || config.autoPoster || config.autoEpisode || config.autoDate)) {
        if (isNewMedia || mpcStatus.rawFileName !== lastFetchedFileName) {
            cachedPosters = []; currentPosterIndex = 0; currentCustomImageIndex = 0;
            cachedShowTitle = null; cachedAnilistMatchMode = null; cachedApiEpisodeTitle = null; cachedPosterSource = null; cachedPosterDebug = null; cachedMediaUrl = null; cachedTitleSourceDebug = 'none'; cachedTmdbReleaseDate = null; cachedTmdbTagline = null;
        }

        const result = await fetchMetadata(mpcStatus.tmdbID, mpcStatus.groupID, mpcStatus.malID, mpcStatus.filePath, { raw: mpcStatus.rawFileName, local: cachedFetchedTitles }, config, signal);
        if (signal.aborted) return;
        if (!result.retry) {
            if (result.showTitle) showTitle = result.showTitle;

            cachedPosters = result.posters || []; currentPosterIndex = 0;
            if (config.randomPoster && cachedPosters.length > 1) {
                currentPosterIndex = Math.floor(Math.random() * cachedPosters.length);
            }
            lastSlideshowTick = Date.now();

            cachedShowTitle = result.showTitle || null;
            cachedAnilistMatchMode = result.anilistMatchMode || (result.titleSourceDebug === 'anilist' ? 'anilist' : null);
            cachedApiEpisodeTitle = result.tmdbEpisodeTitle || null;
            cachedMediaUrl = result.mediaUrl || null;
            cachedTitleSourceDebug = result.titleSourceDebug || 'none';
            cachedTmdbReleaseDate = result.tmdbReleaseDate || null;
            cachedTmdbTagline = result.tmdbTagline || null;
            cachedPosterSource = result.source || 'Not Found';
            cachedPosterDebug = result.debugInfo || null;
			cachedMediaType = result.mediaType || null;

            lastFetchedFileName = mpcStatus.rawFileName; lastTmdbId = mpcStatus.tmdbID;
            lastConfigTmdbId = config.tmdb_id; lastAutoTrigger = currentAutoTrigger;
        }
    }

    // A newer poll may have observed a pause or seek during the lookup.
    mpcStatus = lastMpcStatus;
    const validCustomImages = Array.isArray(config.customImage) ? config.customImage.filter(img => img.trim() !== "") : [];
    const hasCustomImage = validCustomImages.length > 0;

    if (!isNewMedia && config.slideshowInterval > 0) {
        const now = Date.now();
        if (now - lastSlideshowTick >= config.slideshowInterval * 1000) {
            if (hasCustomImage) {
                if (validCustomImages.length > 1) {
                    if (config.randomPoster) {
                        let newIdx = Math.floor(Math.random() * validCustomImages.length);
                        if (newIdx === currentCustomImageIndex) newIdx = (newIdx + 1) % validCustomImages.length;
                        currentCustomImageIndex = newIdx;
                    } else {
                        currentCustomImageIndex = (currentCustomImageIndex + 1) % validCustomImages.length;
                    }
                }
            } else if (cachedPosters.length > 1) {
                if (config.randomPoster) {
                    let newIdx = Math.floor(Math.random() * cachedPosters.length);
                    if (newIdx === currentPosterIndex) newIdx = (newIdx + 1) % cachedPosters.length;
                    currentPosterIndex = newIdx;
                } else {
                    currentPosterIndex = (currentPosterIndex + 1) % cachedPosters.length;
                }
            }
            lastSlideshowTick = now;
        }
    }

    if (cachedShowTitle) showTitle = cachedShowTitle;

    const playerAppearance = mpcStatus.playerAppearance || mpc.DEFAULT_PLAYER_APPEARANCE;
    let largeImageKey = playerAppearance.largeImageKey;
    let portrait = false;
    if (hasCustomImage) {
        largeImageKey = validCustomImages[currentCustomImageIndex] || validCustomImages[0];
    } else if (!mpcStatus.isStopped && config.autoPoster && cachedPosters.length > 0) {
        const selected = cachedPosters[currentPosterIndex];
        const settings = config;
        largeImageKey = await resolvePoster(selected, settings.portraitPoster === true, signal);
        if (signal.aborted || settings !== config) return;
        portrait = largeImageKey.startsWith('https://wsrv.nl/?url=image.tmdb.org/');
        mpcStatus = lastMpcStatus;
    }

    const parsedSE = cachedFetchedTitles.media;
    let finalEpisodeTitle = null;

    if (fetchedEpisodeTitle) {
        finalEpisodeTitle = fetchedEpisodeTitle;
    } else if (config.autoEpisode && cachedApiEpisodeTitle && parsedSE.episode) {
        const actualSeason = forcedSeason !== null ? forcedSeason : parsedSE.season;
        const eFormat = String(parsedSE.episode).padStart(2, '0');

        if (actualSeason === 0) {
            finalEpisodeTitle = `Special Episode ${parsedSE.episode}: ${cachedApiEpisodeTitle}`;
        } else if (cachedTitleSourceDebug === 'anilist' && config.romajiTitle) {
            finalEpisodeTitle = `Episode ${parsedSE.episode}: ${cachedApiEpisodeTitle}`;
        } else if (actualSeason >= 2) {
            const sFormat = String(actualSeason).padStart(2, '0');
            finalEpisodeTitle = `S${sFormat}E${eFormat}: ${cachedApiEpisodeTitle}`;
        } else {
            finalEpisodeTitle = `Episode ${parsedSE.episode}: ${cachedApiEpisodeTitle}`;
        }
    }

    if (!finalEpisodeTitle && parsedSE.episodes?.length === 2 && config.autoEpisode && !config.customText?.trim()) {
        finalEpisodeTitle = `Episode ${parsedSE.episode}`;
    }

    const finalReleaseDate = (config.autoDate ? cachedTmdbReleaseDate : null) || fetchedReleaseDate;

    let activityPayload = buildPayload(mpcStatus, showTitle, finalEpisodeTitle, finalReleaseDate, largeImageKey, config, cachedMediaUrl, cachedMediaType);

    if (!showTitle && finalEpisodeTitle) {
        if (mpcStatus.isPlaying) {
            activityPayload.details = mpcStatus.fileName;
            activityPayload.state = finalEpisodeTitle;
        } else if (mpcStatus.isPaused) {
            activityPayload.details = mpcStatus.fileName;
            activityPayload.largeImageText = finalEpisodeTitle;
        }
    }

    // Movie tagline/release-date override is only valid for an active media
    // payload. When MPC-HC is stopped, payload.js intentionally builds a clean
    // Idle payload ("Idling" / "Nothing is playing" / "Idle"). Do not leak
    // metadata from the last played movie into that stopped state.
    if (!mpcStatus.isStopped && cachedShowTitle && !config.customBigText?.trim() && cachedTmdbTagline) {
        activityPayload.largeImageText = `"${cachedTmdbTagline}"`;

        const taglineDate = (config.autoDate && cachedTmdbReleaseDate) || fetchedReleaseDate;
        if (taglineDate) activityPayload.smallImageText = `(${taglineDate})`;
    }

    // Final stopped-state safety: never carry metadata from the last video
    // into Idle/Stopped. payload.js already supplies the intended idle values;
    // this guard enforces them after all presence-level overrides.
    if (mpcStatus.isStopped) {
        activityPayload.name = undefined;
        activityPayload.details = playerAppearance.name;
        activityPayload.state = 'Nothing is playing';
        activityPayload.smallImageText = 'Idle';
        activityPayload.largeImageKey = playerAppearance.largeImageKey;
        activityPayload.largeImageText = playerAppearance.name;
        activityPayload.detailsUrl = playerAppearance.link;
        activityPayload.buttons = [
            {
                label: 'MPC Rich Presence',
                url: 'https://github.com/butterbot6283/Discord-MPC-Rich-Presence'
            }
        ];
    }

    // Strip both fields after every override, including the movie tagline date.
    if (portrait) {
        delete activityPayload.smallImageKey;
        delete activityPayload.smallImageText;
    }
    pending.sending = true;
    await session.send(activityPayload, mpcStatus, signal);
    if (signal.aborted) return;
    try {
        const currentMediaState = mpcStatus.isPlaying ? 'PLAYING' : (mpcStatus.isPaused ? 'PAUSED' : 'STOPPED');

        if (isNewMedia) {
            const idSource = (mpcStatus.debugIds.txt.tmdb || mpcStatus.debugIds.txt.group || mpcStatus.debugIds.txt.mal) ? "Video Folder TXT" :
            (mpcStatus.debugIds.cache?.tmdb || mpcStatus.debugIds.cache?.group || mpcStatus.debugIds.cache?.mal) ? "rpc_cache.json" :
            (config.tmdb_id) ? "config.json (Manual Override)" :
            (cachedPosterSource && cachedPosterSource.includes('AutoPoster')) ? "Auto (Filename Search)" : "Not Found";

            const titleSource = (config.customText?.trim()) ? `Config customText -> "${config.customText}"` :
            (!showTitle && finalEpisodeTitle) ? `autoPoster OFF -> Fallback to filename "${mpcStatus.fileName}"` :
            (finalEpisodeTitle) ? `Episode Title -> "${finalEpisodeTitle}"` :
            (!config.autoEpisode && !fetchedEpisodeTitle) ? `Not Found -> autoEpisode is OFF in config` :
            (!mpcStatus.isFallback && mpcStatus.title) ? `Video Metadata -> "${mpcStatus.title}"` :
            `Not Found -> Fallback to filename "${mpcStatus.fileName}"`;

            const imageSource = (hasCustomImage) ? `Config customImage -> Active (${validCustomImages.length} URL${validCustomImages.length > 1 ? 's' : ''})` :
            (!config.autoPoster) ? `Not Found -> autoPoster is OFF in config` :
            (cachedPosterSource && cachedPosterSource !== 'Not Found' && cachedPosterSource !== 'Error') ? `Success via ${cachedPosterSource} (${cachedPosters.length} poster${cachedPosters.length !== 1 ? 's' : ''} loaded)` :
            `Not Found -> Fallback to default ${playerAppearance.name} logo`;

            const bigTextSource = (config.customBigText?.trim()) ? `Config customBigText -> "${config.customBigText}"` :
            (!showTitle && finalEpisodeTitle && mpcStatus.isPaused) ? `Overridden with Episode Title -> "${finalEpisodeTitle}"` :
            (config.autoDate && cachedTmdbReleaseDate) ? `TMDb API Date -> "${cachedTmdbReleaseDate}"` :
            (!config.autoDate && !fetchedReleaseDate) ? `Not Found -> autoDate is OFF in config` :
            (fetchedReleaseDate) ? `titles.txt -> "${fetchedReleaseDate}"` :
            `Not Found -> Fallback to "${playerAppearance.name}"`;

            const customImageURL = hasCustomImage ? "used" : null;
            const debugData = {
                idSource, titleSource, imageSource, bigTextSource,
                cachedFetchedTitles, cachedPosterDebug, cachedPosterSource, customImageURL,
                cachedApiEpisodeTitle: config.autoEpisode ? cachedApiEpisodeTitle : null,
                fetchedEpisodeTitle,
                posterCount: cachedPosters.length,
                showTitle: showTitle, mediaUrl: cachedMediaUrl,
                titleSourceDebug: cachedTitleSourceDebug,
                anilistMatchMode: cachedAnilistMatchMode
            };

            logger.logNewMedia(mpcStatus, activityPayload, debugData, config);
        } else {
            logger.logStateUpdate(currentMediaState, activityPayload);
        }
    } catch (err) { console.warn("Presence logging failed", err.code || err.name); }
}

module.exports = { getConfig, handleStatus, setUpdateCallback, disconnect };

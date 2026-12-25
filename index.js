const RPC = require('@xhayper/discord-rpc');
const mpc = require('./mpc');
const logger = require('./logger');
const presence = require('./presence');

const mpcId = '1298018501814128796';

function start(Client = RPC.Client) {
    let client, timer, retryTimer, failures = 0;
    let reading = false, queued = false, revision = 0;

    function poll() {
        if (!client?.user) return;
        if (reading) {
            queued = true;
            return;
        }
        const owner = client;
        const version = revision;
        reading = true;
        mpc.getMpcStatus(presence.getConfig()).then(status => {
            if (client !== owner || version !== revision) return;
            // Keep observing playback even while an earlier lookup is pending.
            presence.handleStatus(status, owner).catch(report);
        }).catch(report).finally(() => {
            reading = false;
            if (queued) {
                queued = false;
                poll();
            }
        });
    }

    function report(err) {
        console.warn('MPC RPC update failed', err.code || err.name);
    }

    presence.setUpdateCallback(status => {
        if (status && client?.user) {
            presence.handleStatus(status, client).catch(report);
            return;
        }
        revision++;
        poll();
    });

    function connect() {
        retryTimer = null;
        const owner = client = new Client({ clientId: mpcId });
        function reconnect() {
            if (client !== owner) return;
            client = null;
            clearInterval(timer);
            timer = null;
            presence.disconnect();
            if (!failures) logger.logDiscordWaiting();
            const delay = Math.min(60000, 5000 * 2 ** failures++);
            retryTimer = setTimeout(connect, delay);
            Promise.resolve().then(() => owner.destroy()).catch(report);
        }
        owner.on('ready', () => {
            if (owner !== client || timer) return;
            failures = 0;
            logger.logReady(mpcId);
            timer = setInterval(poll, 5000);
            poll();
        });
        owner.on('disconnected', () => {
            if (client !== owner) return;
            logger.logDiscordDisconnected();
            reconnect();
        });
        owner.login().catch(reconnect);
    }

    connect();
    return () => {
        clearInterval(timer);
        clearTimeout(retryTimer);
        const owner = client;
        client = null;
        presence.disconnect();
        return owner?.destroy();
    };
}

if (require.main === module) start();
module.exports = { start };

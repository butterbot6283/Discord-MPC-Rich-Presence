// One queue per Discord connection. A late set must finish before a clear
// or the next video's set, even when metadata jobs finish out of order.
function createDelivery(client) {
    let tail = Promise.resolve();
    let last;
    let closed = false;

    function enqueue(next, signal) {
        const task = tail.then(async () => {
            if (closed || signal?.aborted) return false;
            if (next === null) {
                if (last === null) return false;
                await client.user.clearActivity();
            } else {
                // At a fixed rate, start time drift is the difference between
                // observed and predicted playback position in wall seconds.
                if (last && last.signature === next.signature &&
                    Math.abs(last.start - next.start) <= 1500 &&
                    Math.abs(last.end - next.end) <= 1500) return false;
                await client.user.setActivity(next.payload);
            }
            if (!closed) last = signal?.aborted ? undefined : next;
            return true;
        });
        // A rejected operation must not block retries.
        tail = task.catch(() => {});
        return task;
    }

    return {
        close() { closed = true; },
        clear() { return enqueue(null); },
        send(payload, status, signal) {
            const { startTimestamp, endTimestamp, ...visible } = payload;
            const identity = status.isStopped ? null : [
                status.filePath, status.rawFileName, status.parsed?.episode,
                status.duration, status.playbackRate, status.isPaused,
                status.isPaused ? status.position : null
            ];
            const signature = JSON.stringify([identity, visible, endTimestamp != null]);
            return enqueue({ payload, signature, start: startTimestamp, end: endTimestamp ?? 0 }, signal);
        }
    };
}
module.exports = { createDelivery };

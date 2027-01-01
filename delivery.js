// One queue per Discord connection. A late set must finish before a clear
// or the next video's set, even when metadata jobs finish out of order.
function createDelivery(client) {
    let tail = Promise.resolve();
    let last;
    let closed = false;
    const recent = [];
    function recordAttempt() {
        recent.push(Date.now());
        if (recent.length > 5) recent.shift();
    }

    function enqueue(next, signal) {
        const task = tail.then(async () => {
            if (closed || signal?.aborted) return false;
            if (next === null) {
                if (last === null) return false;
                recordAttempt();
                await client.user.clearActivity();
            } else {
                // Discord advances at 1x. Correct even small drift at other speeds.
                if (last && last.signature === next.signature &&
                    Math.abs(last.start - next.start) <= next.tolerance &&
                    Math.abs(last.end - next.end) <= next.tolerance) return false;
                // Reserve priority for visible changes and seeks. Skip routine
                // clock corrections after five attempts within twenty seconds.
                if (last && last.signature === next.signature && last.sample && next.sample &&
                    recent.length === 5 && Date.now() - recent[0] < 20000) {
                    const elapsed = (next.sample.time - last.sample.time) / 1000;
                    const expected = last.sample.position + elapsed * next.sample.rate;
                    if (Math.abs(next.sample.position - expected) <= 1.5) return false;
                }
                recordAttempt();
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
            const tolerance = status.isPlaying && (status.playbackRate ?? 1) !== 1 ? 0 : 1500;
            const sample = status.isPlaying && status.playbackRate > 1
                ? { time: status.sampledAt, position: status.position, rate: status.playbackRate } : null;
            return enqueue({ payload, signature, sample, tolerance, start: startTimestamp, end: endTimestamp ?? 0 }, signal);
        }
    };
}
module.exports = { createDelivery };

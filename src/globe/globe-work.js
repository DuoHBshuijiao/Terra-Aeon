// Yield at scanline/block boundaries. Keep the worker reply private until the
// last slice, and drop it if the view, world or surveyed shore changed.
export function finishWork(work) {
    let step;
    do step = work.next();
    while (!step.done);
    return step.value;
}

function nextTask() {
    if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
    return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function shareWork(work, stale, slice = 2.5, resume = nextTask) {
    let deadline = performance.now() + slice;
    for (;;) {
        const step = work.next();
        if (step.done) return step.value;
        if (performance.now() < deadline) continue;
        await resume();
        if (stale()) {
            work.return();
            throw new DOMException('已取消', 'AbortError');
        }
        deadline = performance.now() + slice;
    }
}

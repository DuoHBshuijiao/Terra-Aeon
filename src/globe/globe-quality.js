// Keep a stable selection density while reducing the cost of a moving frame.
// Consecutive slow frames lower the scale quickly; recovery is deliberately
// slower. Time spent waiting for an input event isn't a renderer sample.
const scales = [1, 0.84, 0.68, 0.54, 0.42];
export function createQuality() {
    let native = false,
        profile = 1,
        step = 0,
        slow = 0,
        fast = 0,
        last = null,
        average = 0,
        moving = false;
    const display = () => Math.min(globalThis.devicePixelRatio || 1, [1, 1.6, 2][profile]);
    function reset() {
        last = null;
        step = slow = fast = 0;
        average = 0;
        moving = false;
    }
    function sample(now, active, playbackOnly = false) {
        if (!active) {
            reset();
            return display();
        }
        const dt = last === null ? 0 : now - last;
        last = now;
        moving = true;
        if (dt > 0) {
            const span = Math.min(dt, 250);
            average = average ? average * 0.7 + span * 0.3 : span;
            // The astronomy clock intentionally requests at most 30 fps.
            const limit = playbackOnly ? 60 : [23, 31, 43][profile];
            slow = average > limit && span > limit ? slow + 1 : 0;
            fast = average < limit * 0.68 ? fast + 1 : 0;
            if (native) return display();
            if (slow >= 3) {
                step = Math.min(profile === 2 ? 2 : 4, step + (average > 2 * limit ? 2 : 1));
                slow = fast = 0;
            } else if (fast >= 24) {
                step = Math.max(0, step - 1);
                fast = 0;
            }
        }
        return display() * scales[step];
    }
    return {
        reset,
        sample,
        display,
        set(mode) {
            native = mode === 'native';
            profile = mode === 'fast' ? 0 : mode === 'fine' ? 2 : 1;
            reset();
        },
        get profile() {
            return profile;
        },
        get moving() {
            return moving;
        },
        get reduced() {
            return step >= 2;
        },
        diagnostics: () => ({
            profile: native ? 'native' : ['fast', 'balanced', 'fine'][profile],
            moving,
            frameMs: average,
            scale: scales[step],
            pixelRatio: display() * scales[step]
        })
    };
}

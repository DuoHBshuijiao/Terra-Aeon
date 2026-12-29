import { cycles, simulationClock, solveSolarTime } from './globe-motion.js';

// A fractional year cuts through a mean solar day. Count both partial days,
// keeping the time of day on the continuous prime-meridian clock.
export function calendarAt(config, hours) {
    const { rotationPeriodHours: day, orbitalPeriodDays: days } = config;
    const year = Math.floor(cycles(hours, day * days));
    const first = Math.floor(cycles(year * days, 1));
    const last = Math.ceil(cycles((year + 1) * days, 1)) - 1;
    const elapsed = cycles(hours, day);
    const index = Math.floor(elapsed);
    return {
        year,
        index,
        first,
        number: index - first + 1,
        count: last - first + 1,
        hour: elapsed === index ? 0 : hours - index * day,
        start: year * (day * days),
        end: (year + 1) * (day * days)
    };
}

export function dateHours(config, date, number) {
    const preserved = (date.first + number - 1) * config.rotationPeriodHours + date.hour;
    // Retain the final partial day even when the original time falls after its end.
    const lastMinute = (Math.ceil(cycles(date.end, 1 / 60)) - 1) / 60;
    return Math.max(date.start, preserved >= date.end ? lastMinute : preserved);
}

export function timeText(hour) {
    if (hour === null) return '未定义';
    // Recover exact minute inputs after subtracting a large day offset or
    // solving a longitude. A few microseconds of error mustn't lose a minute.
    const minutes = Math.floor(hour * 60 + 1e-7);
    return [Math.floor(minutes / 60), minutes % 60].map((v) => String(v).padStart(2, '0')).join(':');
}

export function parseHour(text, day) {
    const match = /^(\d{1,2})[:：]([0-5]\d)$/.exec(text.trim());
    if (!match) return null;
    const hour = Number(match[1]) + Number(match[2]) / 60;
    return hour < day ? hour : null;
}

export function playbackRates(config) {
    const day = config.rotationPeriodHours,
        year = config.orbitalPeriodDays * day;
    return new Map([
        [1 / 60, '1 分钟'],
        [0.25, '15 分钟'],
        [1, '1 小时'],
        [day / 2, '半日'],
        [day, '1 日'],
        [7 * day, '7 日'],
        [year / 4, '1 季'],
        [year, '1 年']
    ]);
}

// The session stores one absolute instant. In solar-lock mode only the
// playback cursor advances continuously. Each new day resolves one instant
// for the entire scene. Never feed the solver's fractional-day shift back
// into the cursor, or slow playback could get stuck on one day.
export function createCalendar(config, initialHours) {
    const cursor = simulationClock(initialHours);
    let hours = initialHours,
        lastIndex = null;
    const day = config.rotationPeriodHours;
    function seek(next, site, target, withinYear) {
        const value = target === null ? next : solveSolarTime(config, next, site.lon, target);
        if (!Number.isFinite(value)) return false;
        // A valid local time may fall in a different year on a shared day.
        if (withinYear !== undefined && calendarAt(config, value).year !== withinYear) return false;
        hours = value;
        lastIndex = Math.floor(cycles(hours, day));
        cursor.seek(target === null ? hours : (lastIndex + 0.5) * day);
        return true;
    }
    return {
        get hours() {
            return hours;
        },
        suspend: () => cursor.suspend(),
        seek,
        tick(now, rate, site, target) {
            const next = cursor.tick(now, rate);
            if (target === null) {
                hours = next;
                return true;
            }
            const index = Math.floor(cycles(next, day));
            if (index === lastIndex) return false;
            lastIndex = index;
            const near = index * day + calendarAt(config, hours).hour;
            const solved = solveSolarTime(config, near, site.lon, target);
            if (solved === null) return null;
            hours = solved;
            return true;
        }
    };
}

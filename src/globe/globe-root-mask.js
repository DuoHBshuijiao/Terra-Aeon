// Keep vegetation behind the exposed strip, including a short irregular
// transition between salt mud, sand and rock. Distances are ground metres.
export function bareShore(shore) {
    return (24 + 16 * shore.mud) * (1 - shore.rock) + 4 * shore.rock;
}

// The terrain shader samples either a RedFormat river map, or the harbour
// RGBA map (R river, G surveyed sea, B survey weight, A reserved). The last
// two channels may be non-zero on perfectly dry ground.
export function dryChannels(image, width, rows, x, y, across = 0, down = 0) {
    const sx = image.width / width,
        sy = image.height / rows;
    const x0 = Math.floor((x + 0.5) * sx - 0.5),
        y0 = Math.floor((y + 0.5) * sy - 0.5);
    const x1 = across ? Math.ceil((x + across + 0.5) * sx - 0.5) : x0 + 1,
        y1 = down ? Math.ceil((y + down + 0.5) * sy - 0.5) : y0 + 1;
    const { data } = image;
    const rgba = data.length === 4 * image.width * image.height;
    for (let j = y0; j <= y1; j++) {
        const row = j * image.width;
        for (let i = x0; i <= x1; i++) {
            const k = row + i;
            if (rgba ? data[k * 4] || data[k * 4 + 1] : data[k]) return false;
        }
    }
    return true;
}

// A stand can be dozens of metres across. Check the shore-facing edge
// as well as the anchor, with a fixed bound even at the finest ground LOD.
// Never sample the packed outer map by overflowing the inner row count.
export function dryStand({ surface, x, y, links }, radius) {
    const data = surface.pixels || surface.map.image.data;
    const { width, rows } = surface.spec;
    const dx = radius / surface.relief.dxMeters,
        dy = radius / surface.relief.dyMeters;
    const left = Math.max(1, x - dx),
        right = Math.min(width - 2, x + dx);
    const top = Math.max(1, y - dy),
        bottom = Math.min(rows - 2, y + dy);
    for (let j = 0; j < 3; j++) {
        const v = j === 1 ? y : j ? bottom : top;
        const row = width * Math.round(v);
        for (let i = 0; i < 3; i++) {
            if (i === 1 && j === 1) continue;
            const u = i === 1 ? x : i ? right : left;
            const k = (row + Math.round(u)) * 4;
            if (data[k] || data[k + 1]) return false;
            if (links && !dryChannels(links, width, rows, u, v)) return false;
        }
    }
    return true;
}

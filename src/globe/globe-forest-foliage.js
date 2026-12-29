import * as THREE from 'three';

// Four tree-local leaf patterns and two coarser reliefs for merged stands.
// The array keeps needles, broad leaves and tree groups isolated even in
// the last mip. No image fetches or camera-dependent textures.
const size = 64;
const layers = 6;
const area = size * size;
const index = (x, y) => (x & (size - 1)) + (y & (size - 1)) * size;

export function foliageRelief() {
    const pixels = new Uint8Array(area * layers * 4);
    const height = new Float32Array(area);
    const tint = new Float32Array(area);
    let seed = 41371;
    function random() {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
    }

    // Overlapping lobes form a relief on a torus. Carry the tint of the
    // visible leaf, including a narrow vein on the large tropical blades.
    function lobe(x, y, angle, length, width, top, fresh, vein = false) {
        const u = Math.cos(angle);
        const v = Math.sin(angle);
        const reach = Math.max(length, width);
        for (let j = Math.ceil(y - reach); j <= y + reach; j++) {
            for (let i = Math.ceil(x - reach); i <= x + reach; i++) {
                const a = ((i - x) * u + (j - y) * v) / length;
                const b = ((j - y) * u - (i - x) * v) / width;
                const dome = 1 - a * a - b * b;
                if (dome <= 0) continue;
                const k = index(i, j);
                const h = top * Math.sqrt(dome);
                if (h <= height[k]) continue;
                height[k] = h;
                tint[k] = fresh + (vein ? 0.24 * Math.max(0, 1 - 5 * Math.abs(b)) : 0);
            }
        }
    }
    for (let layer = 0; layer < layers; layer++) {
        height.fill(0);
        tint.fill(0.24);
        const count = [76, 38, 29, 67, 64, 37][layer];
        for (let i = 0; i < count; i++) {
            const x = size * random();
            const y = size * random();
            const angle = random() * 2 * Math.PI;
            const light = 0.24 + 0.53 * random();
            const crest = 0.54 + 0.43 * random();
            if (layer === 0 || layer === 3) {
                // Fir sprays angle towards the tip. Paired acacia leaflets
                // sit almost perpendicular to their central stem.
                const pine = layer === 0;
                for (let j = -2; j <= 2; j++) {
                    const px = x + 1.95 * j * Math.cos(angle);
                    const py = y + 1.95 * j * Math.sin(angle);
                    for (const side of [-1, 1]) {
                        const a = angle + side * (pine ? 0.52 : 1.27);
                        const r = (pine ? 3.4 : 2.3) - 0.27 * j;
                        lobe(
                            px + r * Math.cos(a),
                            py + r * Math.sin(a),
                            a,
                            r,
                            pine ? 0.88 : 1.21,
                            crest,
                            light + j * 0.07
                        );
                    }
                }
            } else if (layer < 4) {
                // Oak rosettes and the longer overlapping evergreen blades.
                for (let j = 0; j < 5; j++) {
                    const a = angle + j * 2.4;
                    const r = layer === 1 ? 4.3 : 6.6;
                    lobe(x + r * Math.cos(a), y + r * Math.sin(a), a, r, 2.45, crest - 0.04 * j, light, layer === 2);
                }
            } else {
                // Give a low-resolution dome several independent treetops.
                const r = (layer === 4 ? 3.2 : 5) + 2.6 * random();
                lobe(x, y, angle, r, r, crest, light);
                for (let j = 0; j < 4; j++) {
                    const a = angle + j * 1.62;
                    lobe(x + r * Math.cos(a), y + r * Math.sin(a), a, r * 0.65, r * 0.49, crest * 0.73, light);
                }
            }
        }
        // RG stores the tangent slope, B the relief and A the new growth.
        // Recenter B and A so minification cannot change the canopy colour.
        const mean = (field) => field.reduce((sum, v) => sum + v, 0) / area;
        const average = mean(height);
        const green = mean(tint);
        const gain = layer < 4 ? 1 : 1.65;
        const pack = (v) => Math.round(Math.max(0, Math.min(255, 127.5 + 127.5 * v)));
        for (let k = 0; k < area; k++) {
            const x = k % size;
            const y = Math.floor(k / size);
            const p = 4 * (layer * area + k);
            pixels[p] = pack(gain * (height[index(x - 1, y)] - height[index(x + 1, y)]));
            pixels[p + 1] = pack(gain * (height[index(x, y - 1)] - height[index(x, y + 1)]));
            pixels[p + 2] = pack(1.5 * (height[k] - average));
            pixels[p + 3] = pack(1.9 * (tint[k] - green));
        }
    }
    const map = new THREE.DataArrayTexture(pixels, size, size, layers);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = map.needsUpdate = true;
    return map;
}

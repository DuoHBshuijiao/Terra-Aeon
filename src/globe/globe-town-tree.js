// A small orchard, a tall poplar, and a spreading park tree. A continuous
// core survives the loss of the outer boughs when the block switches LOD.
// Coordinates are in crown radii (xz) and fractions of overall height (y).
// River instances use exactly the same mesh and foliage light response.
function broadleaf(width, lean, skirt, count) {
    const column = width < 0.7;
    const vertices = [],
        indices = [];
    function point(x, y, z, nx = 0, ny = 0, nz = 0) {
        const length = Math.hypot(nx, ny, nz) || 1;
        return vertices.push({ x, y, z, nx: nx / length, ny: ny / length, nz: nz / length }) - 1;
    }
    function join(a, b, n) {
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            indices.push(a + i, b + i, b + j, a + i, b + j, a + j);
        }
    }
    function branch(x, y, z, r) {
        const a = vertices.length;
        for (let i = 0; i < 3; i++) {
            const t = (i * Math.PI * 2) / 3;
            point(r * Math.cos(t), r > 0.05 ? -0.16 : 0.19, r * Math.sin(t));
        }
        for (let i = 0; i < 3; i++) {
            const t = (i * Math.PI * 2) / 3;
            point(x + r * 0.44 * Math.cos(t), y, z + r * 0.44 * Math.sin(t));
        }
        join(a, a + 3, 3);
    }
    function tuft(x, y, z, r, h, angle, n, main) {
        const start = vertices.length;
        const rings = main ? (column ? 4 : 2) : 1;
        for (let k = 0; k < rings; k++) {
            for (let i = 0; i < n; i++) {
                const t = angle + (i * 2 * Math.PI) / n + k * 0.42;
                // A poplar has a broad lower skirt, a full middle and a
                // rounded shoulder. Keep the core closed at either LOD.
                const taper = rings === 4 ? [0.76, 1, 0.83, 0.51][k] : 0.89 - 0.16 * k;
                const level = rings === 4 ? [-0.79, -0.29, 0.35, 0.77][k] : main ? k * 0.81 - 0.29 : 0;
                const rad = r * (taper + 0.11 * Math.sin(t * 2.71 + angle));
                const dy = level + 0.095 * Math.cos(3 * t + k);
                const dx = Math.cos(t),
                    dz = Math.sin(t);
                point(x + dx * rad, y + dy * h, z + dz * rad, dx, dy * 1.25, dz);
            }
        }
        const end = start + n * (rings - 1);
        for (let a = start; a < end; a += n) join(a, a + n, n);
        const tip = point(x + 0.16 * r, y + h, z - 0.08 * r, 0.12, 1, -0.08);
        const base = point(x * (main ? 1 : 0.57), y - h * (main ? 1 : 0.53), z * (main ? 1 : 0.57), 0, -1, 0);
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            indices.push(end + i, tip, end + j, start + j, base, start + i);
        }
    }
    branch(lean, 0.58, 0, 0.084);
    tuft(lean, (1 + skirt) * 0.5, 0, width * 0.83, (1 - skirt) * 0.5, 0, 6, true);
    const core = indices.length;
    for (let i = 0; i < count; i++) {
        const angle = 2.39 * i + lean * 3;
        const x = width * 0.58 * Math.cos(angle),
            z = width * 0.58 * Math.sin(angle);
        const y = skirt + 0.12 + (column ? i * 0.185 : 0.31 * ((i * 0.61) % 1));
        if (i < 2) branch(x, y, z, 0.044);
        tuft(x, y, z, width * (0.51 - 0.032 * i), 0.21 - i * 0.012, angle, 5, false);
    }
    return { vertices, indices, core };
}

export const townTrees = [broadleaf(0.99, -0.09, 0.31, 4), broadleaf(0.59, 0.04, 0.22, 3), broadleaf(1, 0.11, 0.41, 5)];

// Metre-locked dapple on overlapping leaf clusters. Dissolve individual
// scales before they alias and soften the leaf response on the unlit side.
export const townTreeGLSL = `
    float leafHash(vec3 p) {
        vec3 a=fract(floor(p)*vec3(.1031,.1030,.0973));
        a+=dot(a,a.yxz+33.33);
        return fract((a.x+a.y)*a.z)-.5;
    }
    float leafDapple(vec3 p,float metres){
        float broad=leafHash(p*1.48)*(1.-smoothstep(205.,760.,metres));
        float fine=leafHash(p*5.8)*(1.-smoothstep(42.,190.,metres));
        return 1.+.54*broad+.39*fine;
    }
    float leafBeam(vec3 n,vec3 sunDir){
        float dp=dot(n,sunDir);
        return .17+.82*max(0.,dp)+.16*max(0.,-dp);
    }
`;

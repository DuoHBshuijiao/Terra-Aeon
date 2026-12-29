import { loadCity } from './globe-urban.js';
import { registerCoast, coastBytes, paintCoast, coastVersion } from './globe-coast.js';
import { nearestRoadApproach } from './globe-roads.js';
import { cityTrack } from './globe-city-track.js';

const tau = Math.PI * 2;
const rad = Math.PI / 180;
const wrap = (x) => x - Math.round(x);
export function settlementIndex(world) {
    const items = [];
    world.cities.forEach((city, id) => {
        if (!(city.pop > 0 && Number.isFinite(city.x + city.y))) return;
        const lon = tau * (city.x / world.W - 0.5),
            lat = Math.PI * (0.5 - city.y / world.H);
        const c = Math.cos(lat);
        items.push({
            id,
            city,
            x: c * Math.cos(lon),
            y: Math.sin(lat),
            z: -c * Math.sin(lon),
            lon: lon / rad,
            lat: lat / rad
        });
    });
    items.sort((a, b) => b.city.pop - a.city.pop || a.id - b.id);
    return {
        items,
        nearest(x, y, z, limit) {
            let pick = null;
            let best = limit * limit;
            for (const t of items) {
                const d = (t.x - x) ** 2 + (t.y - y) ** 2 + (t.z - z) ** 2;
                if (d < best) {
                    best = d;
                    pick = t;
                }
            }
            return pick;
        }
    };
}

export function createSettlements(parent, terrain, draw) {
    const app = parent?.app;
    const world = app?.data,
        map = app?.map;
    if (!world?.cities?.length || !parent.TownView || !terrain) return null;
    const radius = terrain.radiusKm * 1000;
    const index = settlementIndex(world);
    const cache = new Map(),
        sizes = new WeakMap();
    let current = null,
        pending = null,
        disposed = false,
        locked = false,
        failure = null;
    let lastProbe = null;
    function attach(city) {
        if (disposed || app.data !== world) return;
        const old = coastVersion(terrain);
        registerCoast(terrain, city);
        if (coastVersion(terrain) !== old) {
            if (!map.planetViewport) map.baseRevision = (map.baseRevision || 0) + 1;
            draw();
        }
    }
    // Same-origin MapView can publish a newly surveyed harbour even while the
    // planet iframe is hidden. Keep the fine coastline independent of mesh LOD.
    const shore = {
        register: attach,
        paint(ctx, viewport, topic) {
            if (app.data === world) paintCoast(terrain, ctx, viewport, topic);
        }
    };
    map.planetShore = shore;
    for (const city of map.surveyedShores?.values() || []) attach(city);
    function cancel() {
        pending?.abort.abort();
        pending = null;
    }
    function request(id) {
        if (current?.id === id) return Promise.resolve(current);
        if (pending?.id === id) return pending.promise;
        cancel();
        current = null;
        failure = null;
        if (cache.has(id)) {
            current = cache.get(id);
            cache.delete(id);
            cache.set(id, current);
            attach(current);
            draw();
            return Promise.resolve(current);
        }
        const abort = new AbortController();
        const active = { id, abort };
        pending = active;
        active.promise = loadCity(parent, id, abort.signal)
            .then((city) => {
                if (disposed || app.data !== world || abort.signal.aborted || pending !== active) return null;
                attach(city);
                current = city;
                cache.set(id, city);
                while (cache.size > (map.memoryPolicy?.pressure === 'low' ? 1 : 2))
                    cache.delete(cache.keys().next().value);
                return city;
            })
            .catch((err) => {
                if (!abort.signal.aborted && !disposed) {
                    failure = { id, message: err.message };
                    console.warn('城镇布局载入失败', err);
                }
                return null;
            })
            .finally(() => {
                if (pending === active) pending = null;
                draw();
            });
        return active.promise;
    }
    function probe(x, y, z, metres) {
        if (disposed || locked || world !== app.data) return;
        if (map.memoryPolicy?.pressure === 'critical') {
            cancel();
            cache.clear();
            current = lastProbe = null;
            return;
        }
        if (metres > 26000) {
            lastProbe = null;
            if (pending) cancel();
            current = null;
            return;
        }
        if (lastProbe && (lastProbe.x - x) ** 2 + (lastProbe.y - y) ** 2 + (lastProbe.z - z) ** 2 < (160 / radius) ** 2)
            return;
        lastProbe = { x, y, z };
        const nearest = index.nearest(x, y, z, 15000 / radius);
        if (!nearest) {
            cancel();
            current = null;
            failure = null;
            return;
        }
        if (nearest.id !== failure?.id) request(nearest.id);
    }
    function chart(view) {
        if (!view) return;
        const lon = view.lon * rad,
            lat = view.lat * rad;
        probe(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon), view.span * radius * 0.5);
    }
    function cityName(id) {
        const original = world.cities[id].name;
        return app.nameOf?.('city:' + id, original) ?? original;
    }
    // Draw the native street plan into the same unprojected texture that
    // both Mercator and globe consume. Never mutate the editor's renderer.
    function streetMap(opts) {
        const city = current;
        if (!city || opts.town !== city.id || !parent.TownView.createRenderer) return null;
        const { frame, input, skeleton, details } = city;
        const canvas = parent.document.createElement('canvas');
        canvas.width = opts.ow;
        canvas.height = opts.oh;
        const renderer = parent.TownView.createRenderer(canvas);
        renderer.wonderInput = input.city;
        if (input.city.treeCity) renderer.treeCenter = input.ancientGround.center;
        renderer.climate = input.climate;
        renderer.cityName = cityName(city.id);
        // Read edits at draw time, even when the street geometry is cached.
        // TownView stores label edits alongside axes and variant in this record.
        const names = app.names?.['town:c:' + city.id]?.names;
        renderer.labelNames = names && typeof names === 'object' ? { ...names } : {};
        renderer.setSkeleton(skeleton);
        for (const block of details) renderer.addDetail(block);
        const scale = opts.oh / (opts.spanH * frame.metresY);
        renderer.draw({
            cx: opts.townX,
            cy: opts.townY,
            w: opts.ow,
            h: opts.oh,
            s: scale,
            dpr: 1,
            stretch: opts.ow / (opts.spanW * frame.metresX * scale)
        });
        return canvas;
    }
    function cleared(gx, gy, extra = 0) {
        const mask = current?.mask;
        if (!mask) return false;
        const frame = current.frame;
        const x = wrap(gx / terrain.width - frame.originX / world.W) * world.W * frame.metresX;
        const y = (gy / terrain.height - frame.originY / world.H) * world.H * frame.metresY;
        if (Math.abs(x) >= mask.half + extra || Math.abs(y) >= mask.half + extra) return false;
        const k = mask.size / (mask.half * 2);
        const u = (x + mask.half) * k, v = (y + mask.half) * k;
        const size = mask.size;
        if (u >= 0 && v >= 0 && u < size && v < size && mask.data[Math.floor(v) * size + Math.floor(u)]) return true;
        // Check the actual canopy/rock footprint at lot edges. Clamp rows and
        // columns separately so a crown crossing the east edge cannot wrap west.
        const radius = Math.min(7, extra) * k;
        if (radius < 0.5) return false;
        const end = Math.min(size - 1, Math.floor(v + radius));
        for (let row = Math.max(0, Math.floor(v - radius)); row <= end; row++) {
            const dy = Math.max(0, Math.abs(row + 0.5 - v) - 0.5);
            const reach = Math.sqrt(Math.max(0, radius * radius - dy * dy));
            const last = Math.min(size - 1, Math.floor(u + reach));
            for (let col = Math.max(0, Math.floor(u - reach)); col <= last; col++) {
                if (mask.data[row * size + col]) return true;
            }
        }
        return false;
    }
    return {
        world,
        probe,
        chart,
        cityName,
        streetMap,
        cleared,
        items: index.items,
        get city() {
            return current;
        },
        get loading() {
            return !!pending;
        },
        async select(id) {
            locked = true;
            lastProbe = null;
            return request(id);
        },
        route(city) {
            const points = nearestRoadApproach(world, city, radius, 2900);
            const track = cityTrack(points, radius);
            return track && { ...track, id: city.id };
        },
        unlock() {
            locked = false;
            lastProbe = null;
        },
        suspend() {
            locked = false;
            cancel();
            lastProbe = null;
        },
        trim() {
            cache.clear();
            cancel();
            current = lastProbe = null;
        },
        bytes() {
            let total = coastBytes(terrain);
            for (const city of cache.values()) {
                if (!sizes.has(city)) {
                    let bytes = city.mask.data.byteLength + city.mask.roofs.byteLength;
                    for (const block of [...city.details, city.input, ...city.skeleton.roads])
                        for (const a of Object.values(block)) if (ArrayBuffer.isView(a)) bytes += a.byteLength;
                    sizes.set(city, bytes);
                }
                total += sizes.get(city);
            }
            return total;
        },
        diagnostics: () => ({
            city: current?.id,
            loading: pending?.id,
            failure,
            coasts: coastVersion(terrain),
            cached: cache.size
        }),
        dispose() {
            disposed = true;
            if (map.planetShore === shore) delete map.planetShore;
            cancel();
            cache.clear();
            current = null;
        }
    };
}

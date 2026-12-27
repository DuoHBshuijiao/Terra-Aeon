/* 面向桌面抽屉的按需检索。地图与编年数据只读，查询结果只携带稳定对象键。 */
(function (G) {
    'use strict';
    type Pair = { lon: number; lat: number };
    type Hit = {
        key: string;
        name: string;
        kind: string;
        group: string;
        aliases?: string[];
        weight?: number;
        visit: () => void;
    };
    type Page = { key: string; name: string; kind: string; group: string };
    function coordinates(value: string): Pair | string | null {
        const s = value.trim().normalize('NFKC').toUpperCase().replace(/[−–]/g, '-');
        if (!/\d/.test(s) || !/^[\s+\-0-9°,.，、;；NESW纬经南北东西度]+$/u.test(s)) return null;
        const norm = s
            .replace(
                /(北纬|南纬|东经|西经)\s*(\d+(?:\.\d+)?)\s*[°度]?/g,
                (_, dir: string, n: string) =>
                    n + ({ 北纬: 'N', 南纬: 'S', 东经: 'E', 西经: 'W' } as Record<string, string>)[dir] + ' '
            )
            .replace(/([NSEW])\s*(\d+(?:\.\d+)?)\s*°?\s*[,;、]\s*([NSEW])\s*(\d+(?:\.\d+)?)\s*°?$/, '$2$1,$4$3');
        const pair = norm
            .trim()
            .match(/^([+-]?\d+(?:\.\d+)?)\s*°?\s*([NSEW]?)(?:\s*[,;、]\s*|\s+)([+-]?\d+(?:\.\d+)?)\s*°?\s*([NSEW]?)$/);
        if (!pair) return /[°,;、]|[NSEW]/.test(s) ? '请输入纬度、经度，例如 30°N, 120°E。' : null;
        const [, a, da, b, db] = pair;
        if ((da || db) && (!da || !db || /[NS]/.test(da) === /[NS]/.test(db)))
            return '方向应各有一个纬度 N/S 和一个经度 E/W。';
        if ((da && /^[+-]/.test(a)) || (db && /^[+-]/.test(b))) return '请用方向字母或正负号中的一种表示方位。';
        const signed = (v: string, d: string) => Number(v) * (/[SW]/.test(d) ? -1 : 1);
        const [lat, lon] = /[EW]/.test(da) ? [signed(b, db), signed(a, da)] : [signed(a, da), signed(b, db)];
        if (!Number.isFinite(lat) || Math.abs(lat) > 90)
            return !da && Math.abs(lat) <= 180 && Math.abs(lon) <= 90
                ? '纬度超出 ±90°，是否颠倒了顺序？请先输入纬度，或标 E/W、N/S。'
                : '纬度需在 −90° 到 90° 之间。';
        if (!Number.isFinite(lon) || Math.abs(lon) > 180) return '经度需在 −180° 到 180° 之间。';
        return { lat, lon };
    }
    const clean = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
    function select(hits: Hit[], query: string, group: string, limit: number) {
        const key = clean(query);
        const counts: Record<string, number> = {};
        const matches: { h: Hit; score: number; alias: string }[] = [];
        for (const h of hits) {
            const name = clean(h.name);
            const alias = h.aliases?.find((s) => s && clean(s).includes(key)) || '';
            const i = name.indexOf(key);
            if (i < 0 && !alias) continue;
            counts[h.group] = (counts[h.group] ?? 0) + 1;
            if (group && h.group !== group) continue;
            const score = name === key ? 0 : alias && clean(alias) === key ? 1 : i === 0 ? 2 : i > 0 ? 3 : 4;
            matches.push({ h, score, alias: i < 0 ? alias : '' });
        }
        const order = new Intl.Collator('en', { numeric: true });
        matches.sort(
            (a, b) => a.score - b.score || (b.h.weight || 0) - (a.h.weight || 0) || order.compare(a.h.key, b.h.key)
        );
        const page = matches.slice(0, Math.max(1, limit));
        const items: Page[] = page.map(({ h, alias }) => ({
            key: h.key,
            name: h.name,
            group: h.group,
            kind: h.kind + (alias && !h.kind.includes(alias) ? ' · ' + alias : '')
        }));
        return { items, counts, total: matches.length, actions: new Map(page.map(({ h }) => [h.key, h.visit])) };
    }
    Object.assign(G, { PlaceSearch: { coordinates, select, clean } });
})(globalThis);

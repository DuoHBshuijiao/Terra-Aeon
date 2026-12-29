import recipes from './globe-asset-recipes.json';
export { recipes };
export const validName = (v) => typeof v === 'string' && /^[\p{L}\p{N}_ -]{1,32}$/u.test(v) && v.trim().length > 0;
export const limits = { height: [0.5, 28, 0.05], width: [0.5, 24, 0.1], trunk: [0, 0.78, 0.01] };

export async function loadRecipe(file) {
    if (file.size > 8192) throw Error('配方过大');
    const { recipe: r, seed, season, base } = JSON.parse(await file.text());
    let at = recipes.findIndex((a) => a.name === (base ?? r.name) && a.form === r.form);
    if (at < 0) at = recipes.findIndex((a) => a.form === r.form);
    const color = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
    if (
        at < 0 ||
        !validName(r.name) ||
        !Number.isInteger(seed) ||
        seed < 1 ||
        seed > 999999 ||
        ![0, 1, 2].includes(season) ||
        !color(r.foliage) ||
        !color(r.wood) ||
        typeof r.deciduous !== 'boolean'
    )
        throw Error('配方无效');
    for (const [key, [min, max, step]] of Object.entries(limits)) {
        const v = r[key];
        if (!Number.isFinite(v) || v < min || v > max || Math.abs(v / step - Math.round(v / step)) > 1e-7)
            throw Error('数值超出范围');
    }
    return { recipe: Object.fromEntries(Object.keys(recipes[at]).map((k) => [k, r[k]])), at, seed, season };
}

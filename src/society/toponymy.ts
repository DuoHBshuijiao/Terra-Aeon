// 地名生成与历史演化策略注册表。表意（logographic）与表音（phonographic）语系均通过此接口接入。
interface ToponymyContactSource {
    readonly libId: string;
    readonly name: string;
    readonly raw?: string;
    readonly root?: string;
}

interface ToponymyContactResult {
    readonly name: string;
    readonly strategy: 'hybrid' | 'transliterate' | 'retain';
    readonly raw?: string;
    readonly source: string;
}

interface ToponymyProvider {
    readonly id: string;
    readonly mode: 'logographic' | 'phonographic';
    readonly optIn?: boolean;
    allowed(name: string): boolean;
    soundCost?(name: string): number;
    compoundStates?(lib: NameLib, used: Set<string>, random: NameRng, count: number): string[];
    romanize?(name: string): string;
    adapt?(source: ToponymyContactSource, roll: number): ToponymyContactResult | undefined;
    derive?(context: unknown): unknown[];
    districts?(context: unknown, tradition: unknown): unknown;
    ruins?(
        cities: unknown[],
        width: number,
        cellKm: number
    ): (city: unknown, year: number, used: Set<string>) => string | undefined;
    evolution?(
        seed: number,
        cities: unknown[],
        width: number,
        cellKm: number
    ): (
        state: unknown,
        year: number,
        owner: number,
        key: string,
        local: boolean,
        dynasty: boolean,
        initial: string | undefined,
        origin: [string, string, number?] | undefined,
        manual: boolean,
        used: Set<string>,
        draw: () => string
    ) => void;
    variant?(level: string): Record<string, unknown> | undefined;
}

interface ToponymyRegistry {
    register(provider: ToponymyProvider): ToponymyProvider;
    get(id: string | undefined): ToponymyProvider | undefined;
    list(): ToponymyProvider[];
    isOptIn(id: string | undefined): boolean;
    allowed(libId: string | undefined, name: string): boolean;
    adapt(source: ToponymyContactSource, targetLibId: string | undefined, roll: number): ToponymyContactResult | undefined;
}

(function (G: typeof globalThis & { Toponymy?: ToponymyRegistry }) {
    'use strict';
    const providers = new Map<string, ToponymyProvider>();
    const registry: ToponymyRegistry = {
        register(provider: ToponymyProvider): ToponymyProvider {
            providers.set(provider.id, provider);
            return provider;
        },
        get(id: string | undefined): ToponymyProvider | undefined {
            return id ? providers.get(id) : undefined;
        },
        list(): ToponymyProvider[] {
            return [...providers.values()];
        },
        isOptIn(id: string | undefined): boolean {
            if (!id || !providers.size) return false;
            const provider = providers.get(id);
            return !provider || provider.optIn === true;
        },
        allowed(libId: string | undefined, name: string): boolean {
            const provider = libId ? providers.get(libId) : undefined;
            return provider ? provider.allowed(name) : true;
        },
        adapt(
            source: ToponymyContactSource,
            targetLibId: string | undefined,
            roll: number
        ): ToponymyContactResult | undefined {
            if (!targetLibId || source.libId === targetLibId) return undefined;
            const target = providers.get(targetLibId);
            if (!target?.adapt) return undefined;
            // 若源语系提供 romanize 且调用方未传 raw，自动补全音形供表音语系音译
            const roman = source.raw === undefined ? providers.get(source.libId)?.romanize?.(source.name) : undefined;
            const enriched: ToponymyContactSource =
                roman !== undefined ? { ...source, raw: roman } : source;
            return target.adapt(enriched, roll);
        }
    };
    G.Toponymy = registry;
})(globalThis);

// The Windows server preloads settings before the shell, engine and globe evaluate their first script.
interface Window {
    PlanetPreferenceSeed?: {
        values: Record<string, string>;
        skipBrowser: boolean;
        storageID: string;
        unavailable: boolean;
    };
    PlanetPreferences?: Pick<Storage, 'getItem' | 'setItem'> & { flush(): Promise<void> };
}

(function (G: Window) {
    'use strict';
    const seed = G.PlanetPreferenceSeed;
    // Iframes share the shell's read-through cache and ordered writer, but never another origin's settings.
    try {
        const shared = G.parent !== G && G.parent.PlanetPreferences;
        if (shared && seed?.storageID && G.parent.PlanetPreferenceSeed?.storageID === seed.storageID) {
            G.PlanetPreferences = shared;
            return;
        }
    } catch {
        // A standalone embedded page may have an unrelated parent.
    }
    const values = new Map(Object.entries(seed?.values ?? {}));
    const pending = new Map<string, string>();
    let writing: Promise<void> | undefined;

    async function drain(): Promise<void> {
        if (!pending.size) return;
        if (!seed || seed.unavailable) throw new Error('无法读取本机偏好设置');
        while (pending.size) {
            const entry = pending.entries().next().value;
            if (!entry) break;
            const [key, value] = entry;
            const response = await G.fetch('/__planet_data__/kv/preferences/' + encodeURIComponent(key), {
                method: 'PUT',
                headers: { 'X-Planet-Storage': seed.storageID },
                body: value,
                keepalive: value.length < 15000,
                signal: AbortSignal.timeout(10000)
            });
            if (!response.ok) throw new Error('偏好设置写入失败');
            if (pending.get(key) === value) pending.delete(key);
        }
    }
    function flush(): Promise<void> {
        return (writing ??= drain().finally(() => {
            writing = undefined;
        }));
    }
    function setItem(key: string, value: string): void {
        if (values.get(key) === value && !pending.has(key)) return;
        values.set(key, value);
        pending.set(key, value);
        if (!writing) {
            void flush().catch(() => G.dispatchEvent(new Event('planet-preferences-error')));
        }
    }
    G.PlanetPreferences = {
        getItem(key: string): string | null {
            if (values.has(key)) return values.get(key) ?? null;
            if (!seed || seed.unavailable || seed.skipBrowser) return null;
            // Only read a named setting requested by the application, never enumerate the browser's storage.
            try {
                const legacy = G.localStorage.getItem(key);
                if (legacy !== null) setItem(key, legacy);
                return legacy;
            } catch {
                return null;
            }
        },
        setItem,
        flush
    };
})(globalThis.window);

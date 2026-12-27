'use strict';

class CDPClient {
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.ws = null;
        this.nextId = 1;
        this.pending = new Map();
        this.listeners = new Map();
    }

    async connect() {
        await new Promise((resolve, reject) => {
            const ws = new WebSocket(this.wsUrl);
            this.ws = ws;
            ws.addEventListener('close', () => {
                for (const p of this.pending.values()) p.reject(new Error('DevTools disconnected'));
                this.pending.clear();
            });
            ws.addEventListener('open', () => resolve());
            ws.addEventListener('error', (err) => reject(err));
            ws.addEventListener('message', (ev) => {
                const msg = JSON.parse(String(ev.data));
                if (msg.id) {
                    const p = this.pending.get(msg.id);
                    if (p) {
                        this.pending.delete(msg.id);
                        if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
                        else p.resolve(msg.result);
                    }
                } else if (msg.method) {
                    const key = msg.sessionId ? `${msg.sessionId}:${msg.method}` : msg.method;
                    for (const k of new Set([key, msg.method])) {
                        const list = this.listeners.get(k);
                        if (list) {
                            for (const fn of list.slice()) fn(msg.params, msg.sessionId);
                        }
                    }
                }
            });
        });
    }

    on(method, fn) {
        if (!this.listeners.has(method)) this.listeners.set(method, []);
        this.listeners.get(method).push(fn);
        return () => {
            const list = this.listeners.get(method);
            if (!list) return;
            const i = list.indexOf(fn);
            if (i >= 0) list.splice(i, 1);
        };
    }

    send(method, params = {}, sessionId = undefined) {
        const id = this.nextId++;
        const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify(payload));
        });
    }

    close() {
        if (this.ws) {
            try {
                this.ws.close();
            } catch {}
        }
    }
}

// A scoped report uses just samples below the selected call frames. V8 may
// expose several roots for the same function, e.g. under different callers.
function summarizeProfile(profile, topN = 25, selectRoot) {
    const nodes = new Map();
    for (const n of profile.nodes || []) nodes.set(n.id, n);
    const parentOf = new Map();
    for (const n of profile.nodes || []) {
        for (const c of n.children || []) parentOf.set(c, n.id);
    }
    const scope = new Set();
    if (selectRoot) {
        const pending = [];
        for (const node of nodes.values()) {
            if (selectRoot(node.callFrame)) pending.push(node.id);
        }
        while (pending.length) {
            const id = pending.pop();
            if (scope.has(id)) continue;
            scope.add(id);
            for (const child of nodes.get(id)?.children || []) pending.push(child);
        }
        if (!scope.size) return null;
    }
    const samples = profile.samples || [];
    const deltas = profile.timeDeltas || [];
    const selfUs = new Map();
    const totalUs = new Map();
    const names = new Map();
    for (const [id, node] of nodes) {
        const cf = node.callFrame;
        if (!cf) continue;
        const file = cf.url ? cf.url.split('/').pop().split('?')[0] : '(native)';
        names.set(id, `${cf.functionName || '(anonymous)'} @ ${file}:${cf.lineNumber + 1}`);
    }
    let sumUs = 0, sampleCount = 0;
    for (let i = 0; i < samples.length; i++) {
        const leaf = samples[i];
        if (selectRoot && !scope.has(leaf)) continue;
        const dt = deltas[i] || 0;
        sumUs += dt;
        sampleCount++;
        const lk = names.get(leaf) || '(unknown)';
        selfUs.set(lk, (selfUs.get(lk) || 0) + dt);
        const seen = new Set();
        let cur = leaf;
        while (cur !== undefined && (!selectRoot || scope.has(cur))) {
            const k = names.get(cur) || '(unknown)';
            if (!seen.has(k)) {
                seen.add(k);
                totalUs.set(k, (totalUs.get(k) || 0) + dt);
            }
            cur = parentOf.get(cur);
        }
    }
    const topSelf = [...selfUs.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, topN)
        .map(([fn, us]) => ({
            fn,
            selfMs: +(us / 1000).toFixed(1),
            selfPct: +((us / (sumUs || 1)) * 100).toFixed(2),
            totalMs: +((totalUs.get(fn) || 0) / 1000).toFixed(1)
        }));
    const topTotal = [...totalUs.entries()]
        .filter(([fn]) => !fn.startsWith('(root)') && !fn.startsWith('(program)') && !fn.startsWith('(idle)'))
        .sort((a, b) => b[1] - a[1])
        .slice(0, topN)
        .map(([fn, us]) => ({
            fn,
            totalMs: +(us / 1000).toFixed(1),
            totalPct: +((us / (sumUs || 1)) * 100).toFixed(2),
            selfMs: +((selfUs.get(fn) || 0) / 1000).toFixed(1)
        }));
    return { totalSampledMs: +(sumUs / 1000).toFixed(1), sampleCount, topSelf, topTotal };
}

module.exports = { CDPClient, summarizeProfile };

// 每个子线程一次只处理一个块。压缩结果保持 gzip 格式，解压结果移交给调用方。
(function (G: { postMessage: (message: unknown, options?: StructuredSerializeOptions) => void }) {
    'use strict';
    addEventListener('message', async (event: MessageEvent<unknown>) => {
        const job = event.data;
        if (!job || typeof job !== 'object' || !('blob' in job) || !(job.blob instanceof Blob) || !('op' in job)) {
            G.postMessage(null);
            return;
        }
        try {
            if (job.op === 'gzip') {
                const stream = job.blob.stream().pipeThrough(new CompressionStream('gzip'));
                G.postMessage(await new Response(stream).blob());
            } else if (job.op === 'expand') {
                const stream = job.blob.stream().pipeThrough(new DecompressionStream('gzip'));
                const data = await new Response(stream).arrayBuffer();
                G.postMessage(data, { transfer: [data] });
            } else G.postMessage(null);
        } catch {
            G.postMessage(null);
        }
    });
})(globalThis);

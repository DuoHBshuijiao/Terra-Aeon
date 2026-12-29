/* 球体与城市页跟随工作台的主题。单独打开时与首页使用相同的默认值。 */
(() => {
    'use strict';
    const root = document.documentElement;
    let source = null;
    try {
        source = window.parent !== window ? window.parent.document.documentElement : null;
    }
    catch (_) { }
    function read() {
        let theme = source && source.dataset.theme;
        if (!theme) {
            try {
                theme = (window.PlanetPreferences ?? localStorage).getItem('atlas-theme');
            }
            catch (_) { }
        }
        root.dataset.theme = theme === 'dark' ? 'dark' : 'light';
    }
    read();
    let observer = null;
    if (source) {
        observer = new MutationObserver(read);
        observer.observe(source, { attributes: true, attributeFilter: ['data-theme'] });
        const cleanup = () => {
            if (observer) {
                observer.disconnect();
                observer = null;
            }
        };
        window.addEventListener('pagehide', cleanup);
        window.addEventListener('unload', cleanup);
    }
    window.addEventListener('storage', event => { if (event.key === 'atlas-theme')
        read(); });
})();

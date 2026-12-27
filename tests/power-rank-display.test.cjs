const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// 第一国人少但训练较好。用常备人数替代折算兵力时，数值顺序会与条长相反。
function ranking() {
    const listeners = {};
    const list = { scrollTop: 0 };
    let html = '';
    const panel = {
        scrollTop: 0,
        set innerHTML(value) {
            html = value;
            this.scrollTop = 0;
        },
        get innerHTML() {
            return html;
        },
        addEventListener(name, handler) {
            listeners[name] = handler;
        },
        querySelector(selector) {
            return selector === '.pr-list' ? list : null;
        }
    };
    const document = {
        createElement: () => panel,
        getElementById: () => null,
        body: { appendChild() {} },
        addEventListener() {}
    };
    const window = {
        Military: {
            UNITS: [
                { t: 1, e: 1 },
                { t: 0.25, e: 0.25 }
            ],
            SYSTEMS: { warband: { reserve: [] } }
        },
        MilitaryUI: {
            armyAt: (_, p) => ({ stations: [{ n: p === 0 ? 800 : 1200, unit: p }] }),
            msysAt: () => 'warband'
        }
    };
    const source = fs.readFileSync(path.join(__dirname, '../site/engine/app/power-rank.js'), 'utf8');
    vm.runInNewContext(source, { document, window, clearTimeout });
    const rank = window.PowerRank;
    rank.init({
        year: 10,
        focus: -1,
        H: { nR: 2, polities: [{}, {}], weight: [0, 1, 2], area: [0, 1, 2] },
        snapshotAt: () => null,
        ownerAt: (region) => region - 1,
        countryOf: (p) => p,
        stageAt: () => 1,
        isRebel: () => false,
        capAt: () => null,
        liegeAt: () => -1,
        polName: (p) => ['甲国', '乙国'][p],
        dateLabel: () => '第十年'
    });
    rank.show();
    function sortBy(sort) {
        listeners.click({ target: { closest: (s) => (s === '[data-sort]' ? { dataset: { sort } } : null) } });
    }
    return { panel, rank, sortBy };
}

test('军力榜的名次、显示兵力和条长都按训练与装备折算', () => {
    const { panel, sortBy } = ranking();
    sortBy('mil');
    const rows = panel.innerHTML.split('<ol')[1].split('</li>');
    assert.match(rows[0], /甲国.*?width:100\.00%.*?800<em>兵/s);
    assert.match(rows[1], /乙国.*?width:37\.50%.*?300<em>兵/s);
    sortBy('pop');
    assert.match(panel.innerHTML.split('<ol')[1].split('</li>')[0], /乙国.*?width:100\.00%/s);
});

test('国力面板刷新保留阅读位置，主动换排序回到首名', () => {
    const { panel, rank, sortBy } = ranking();
    panel.scrollTop = 380;
    rank.refresh();
    assert.equal(panel.scrollTop, 380);
    sortBy('mil');
    assert.equal(panel.scrollTop, 0);
});

const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

test('menu and toolbar describe local previews, with English fallback and Chinese author labels', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    assert.match(html, /data-i18n="ironmoon.playtest"/);
    assert.match(html, /data-i18n-title="ironmoon.playtestHint" data-i18n-aria="ironmoon.playtest"/);
    assert.match(html, /Ctrl\+R 从当前地图试玩/);
    const sandbox = {
        window: { dispatchEvent() {} },
        document: { readyState: 'complete', documentElement: {}, addEventListener() {}, querySelectorAll() { return []; } },
        localStorage: { getItem() { return null; }, setItem() {} },
        CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    };
    sandbox.window.document = sandbox.document;
    const source = fs.readFileSync(path.join(__dirname, '../src/I18nManager.js'), 'utf8');
    const manager = vm.runInNewContext(source + '\nwindow.I18n;', sandbox);
    assert.equal(manager.t('ironmoon.playtest'), 'Local Defold Playtest');
    assert.match(manager.t('ironmoon.playtestHint'), /isolated copy.*current game workspace.*default entry/);
    manager.setLanguage('zh-Hans', { persist: false });
    assert.equal(manager.t('ironmoon.playtest'), '局部 Defold 试玩');
    assert.match(manager.t('ironmoon.playtestHint'), /未提交 Lua.*不更新正式导出或默认入口/);
    manager.setLanguage('fr', { persist: false });
    assert.equal(manager.t('ironmoon.playtest'), 'Local Defold Playtest');
});

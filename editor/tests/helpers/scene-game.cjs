const path = require('node:path'), fs = require('node:fs');
const root = path.resolve(process.env.IRONMOON_DEFOLD_ROOT || path.join(__dirname,'../../../reference-runtime'));
if (!fs.existsSync(path.join(root,'main/rebuilder/scene_analysis.lua'))) {
    throw new Error('Set IRONMOON_DEFOLD_ROOT to a game checkout with the shared scene analysis contract.');
}
module.exports = {root, external: !!process.env.IRONMOON_DEFOLD_ROOT,
    config: {version:1,id:'test',qaNamespace:'scene_test',defoldRoot:root}};

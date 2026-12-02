// Rebuild the PNGs used by the editor and the multi-resolution Windows icon.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');
const { PNG } = require('pngjs');

async function main() {
    const { imagesToIco } = await import('png-to-ico');
    const target = path.join(__dirname, '..', 'images');
    const sheet = fs.readFileSync(path.join(__dirname, 'toolbar.svg'), 'utf8');
    const mark = fs.readFileSync(path.join(__dirname, 'app-mark.svg'), 'utf8');
    const defs = sheet.match(/<defs>[\s\S]*?<\/defs>/)[0];
    const check = process.argv.includes('--check');
    const expected = new Set();
    function emit(file, bytes) {
        expected.add(file);
        const location = path.join(target, file);
        if (check) {
            if (!fs.readFileSync(location).equals(bytes)) throw Error(`Regenerate ${file} with npm run icons`);
        } else {
            fs.writeFileSync(location, bytes);
        }
    }
    function png(svg, width) {
        return new Resvg(svg, {fitTo:{mode:'width', value:width}}).render().asPng();
    }
    for (const [, name, body] of sheet.matchAll(/<symbol id="([A-Za-z0-9-]+)">([\s\S]*?)<\/symbol>/g)) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${defs}
            <g stroke="#233643" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>\n`;
        emit(`icon-${name}.svg`, Buffer.from(svg, 'utf8'));
        emit(`icon-${name}.png`, png(svg, 64));
    }
    emit('icon.png', png(mark, 256));
    emit('logo.png', png(mark, 256));
    const sizes = [16, 24, 32, 48, 64, 128, 256];
    emit('icon.ico', imagesToIco(sizes.map(size => PNG.sync.read(png(mark, size)))));
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    for (const [, file] of html.matchAll(/(?:src|href)="images\/([^"]+)"/g)) {
        if (!expected.has(file)) throw Error(`Unknown editor image ${file}`);
    }
    console.log(`${check ? 'Verified' : 'Rendered'} ${expected.size} editor assets.`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });

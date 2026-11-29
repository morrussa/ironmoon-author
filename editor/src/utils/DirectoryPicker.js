// Keep folder dialogs out of NW.js: nwdirectory can terminate Chromium on Windows.
class RRDirectoryPicker {
    static async pick(initial = '', dependencies = {}) {
        const platform = dependencies.platform || process.platform;
        try {
            if (platform === 'win32') {
                const path = require('path');
                const spawn = dependencies.spawn || require('child_process').spawn;
                const script = path.join(dependencies.editorRoot || process.cwd(), 'src', 'utils', 'pick-directory.ps1');
                return await new Promise((resolve, reject) => {
                    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-STA', '-File', script], {
                        shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
                        env: { ...process.env, RR_PICK_DIRECTORY_INITIAL: String(initial || '') }
                    });
                    const output = [];
                    let error = '';
                    child.stdout.on('data', bytes => { output.push(Buffer.from(bytes)); });
                    child.stderr.on('data', bytes => { error = (error + bytes.toString('utf8')).slice(-4096); });
                    child.on('error', reject);
                    child.on('close', code => {
                        if (code !== 0) return reject(new Error(error || `Folder dialog exited (${code}).`));
                        try {
                            const result = JSON.parse(Buffer.concat(output).toString('utf8').replace(/^\uFEFF/, '').trim());
                            if (result === null || typeof result === 'string') resolve(result || '');
                            else reject(new Error('Invalid folder dialog response.'));
                        } catch (e) { reject(e); }
                    });
                });
            }
            return await new Promise(resolve => {
                const input = document.createElement('input');
                input.type = 'file';
                input.setAttribute('nwdirectory', '');
                if (initial) input.setAttribute('nwworkingdir', initial);
                input.addEventListener('change', () => resolve(input.files?.[0]?.path || input.value || ''));
                input.addEventListener('cancel', () => resolve(''));
                input.click();
            });
        } catch (error) {
            if (dependencies.throwErrors) throw error;
            console.error('Folder dialog failed:', error);
            if (typeof RRDialog !== 'undefined') {
                await RRDialog.alert(`无法打开文件夹选择器：\n${error.message}`, { title: '选择文件夹', kind: 'error' });
            }
            return '';
        }
    }
}
if (typeof window !== 'undefined') window.RRDirectoryPicker = RRDirectoryPicker;
if (typeof module !== 'undefined' && module.exports) module.exports = RRDirectoryPicker;

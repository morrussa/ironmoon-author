// Local author-data protection. Recovery files never contain player saves.
class IronmoonProjectSafety {
    static active = null;
    static internal = false;
    static sources = null;

    static io() {
        return { fs: require('fs'), path: require('path'),
            atomic: (typeof window !== 'undefined' && window.RRWriteFileAtomicSync) || require('../utils/FsAtomic.js') };
    }

    static authorFiles() {
        return typeof IronmoonAuthorFiles !== 'undefined' ? IronmoonAuthorFiles : require('./AuthorFiles.js');
    }

    static isAuthorName(name) {
        return ['project.rpgreactor', 'project.lua', 'ironmoon.project.json', 'ironmoon.project.lua'].includes(name)
            || /^data\/[A-Za-z0-9_.-]+\.(json|lua)$/.test(name);
    }

    static physicalName(root, name) {
        const { fs, path } = this.io();
        return path.relative(root, this.authorFiles().resolve(path.join(root, name), fs, path)).replace(/\\/g, '/');
    }

    static digest(data) {
        return require('crypto').createHash('sha256').update(data).digest('hex');
    }

    static sourceNames(root) {
        const { fs, path } = this.io();
        const names = ['project.rpgreactor', 'ironmoon.project.json',
            ...['MapInfos', 'System', 'Tilesets', 'CommonEvents', 'Actors', 'Items', 'Weapons',
                'Armors', 'Troops', 'Database.names'].map(name => `data/${name}.json`)];
        for (const name of fs.readdirSync(path.join(root, 'data'))) {
            if (/^Map\d+(?:\.r3d)?\.(json|lua)$/.test(name)) names.push(`data/${name}`);
        }
        return [...new Set(names.map(name => this.physicalName(root, name)))];
    }

    static trackSources(root) {
        const { fs, path } = this.io();
        root = fs.realpathSync(root);
        const versions = {};
        for (const name of this.sourceNames(root)) versions[name] = this.fingerprint(path.join(root, name));
        this.sources = { root, versions };
    }

    static sourceName(file) {
        if (!this.sources) return null;
        const { path } = this.io();
        const name = path.relative(this.sources.root, path.resolve(file)).replace(/\\/g, '/');
        return this.isAuthorName(name) ? name : null;
    }

    static conflict(names) {
        const error = new Error(`作者文件已被其他程序修改，保存已停止。当前文件和编辑草稿均保留；请交接后重开工程：\n${names.join('\n')}`);
        error.code = 'IRONMOON_SOURCE_CONFLICT';
        return error;
    }

    static assertSources(root) {
        const { fs, path } = this.io();
        if (!this.sources || fs.realpathSync(root) !== this.sources.root) return;
        const names = new Set([...Object.keys(this.sources.versions), ...this.sourceNames(root)]);
        const changed = [...names].filter(name =>
            this.fingerprint(path.join(root, name)) !== (this.sources.versions[name] ?? null));
        if (changed.length) throw this.conflict(changed);
    }

    static beforeMutation(file) {
        const name = this.sourceName(file);
        if (name && this.fingerprint(file) !== (this.sources.versions[name] ?? null)) throw this.conflict([name]);
    }

    static afterWrite(fs, file, data) {
        const name = this.sourceName(file);
        if (name) this.sources.versions[name] = this.digest(data);
    }

    static afterDelete(file) {
        const name = this.sourceName(file);
        if (name) this.sources.versions[name] = null;
    }

    static target(root, relative) {
        const { fs, path } = this.io();
        if (!this.isAuthorName(relative)) {
            throw new Error(`Unsafe author recovery path: ${relative}`);
        }
        const target = path.join(root, relative);
        const inside = path.relative(fs.realpathSync(root), fs.realpathSync(path.dirname(target)));
        if (inside.startsWith('..') || path.isAbsolute(inside)
            || (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink())) {
            throw new Error('Author data may not escape its project through a link.');
        }
        return target;
    }

    static folder(root) {
        const { fs, path } = this.io();
        const folder = path.join(root, '.ironmoon');
        fs.mkdirSync(folder, { recursive: true });
        if (fs.lstatSync(folder).isSymbolicLink()) throw new Error('Recovery folder may not be a link.');
        return folder;
    }

    static writeInternal(file, value) {
        const { fs, atomic } = this.io();
        const before = this.internal;
        this.internal = true;
        try { atomic(fs, file, JSON.stringify(value), 'utf8'); }
        finally { this.internal = before; }
    }

    static archive(root, file, kind) {
        const { fs, path } = this.io();
        if (!fs.existsSync(file)) return;
        const managed = kind === 'backup';
        const destination = path.join(this.folder(root),
            `${managed ? 'backup-v2' : kind}-${Date.now()}-${require('crypto').randomUUID()}.${managed ? 'jsonl' : 'json'}`);
        fs.renameSync(file, destination);
        if (managed) {
            try { this.pruneBackups(root, 32, 256 * 1024 * 1024, destination); }
            catch (error) { console.warn('Saved successfully; backup retention could not finish:', error); }
        }
    }

    static pruneBackups(root, maxFiles = 32, maxBytes = 256 * 1024 * 1024, latest = null) {
        const { fs, path } = this.io(), folder = this.folder(root);
        const candidates = fs.readdirSync(folder)
            .filter(name => /^backup-v2-\d+-[a-f0-9-]{36}\.jsonl$/.test(name))
            .map(name => {
                const file = path.join(folder, name), stat = fs.lstatSync(file);
                return { file, stat };
            }).filter(entry => entry.stat.isFile() && !entry.stat.isSymbolicLink())
            .sort((a, b) => a.file === latest ? -1 : b.file === latest ? 1
                : b.stat.mtimeMs - a.stat.mtimeMs || b.file.localeCompare(a.file));
        let bytes = 0;
        for (const [index, entry] of candidates.entries()) {
            bytes += entry.stat.size;
            // Always keep the newest backup, even if a single save exceeds the budget.
            if (index > 0 && (index >= maxFiles || bytes > maxBytes)) {
                const current = fs.lstatSync(entry.file);
                if (current.isFile() && !current.isSymbolicLink()
                    && current.size === entry.stat.size && current.mtimeMs === entry.stat.mtimeMs) fs.unlinkSync(entry.file);
            }
        }
    }

    static begin(root, { captureValues = false } = {}) {
        if (this.active) throw new Error('An author save is already running.');
        const { fs, path } = this.io();
        root = fs.realpathSync(root);
        this.assertSources(root);
        const file = path.join(this.folder(root), 'transaction.json');
        if (fs.existsSync(file)) throw new Error('An interrupted save needs recovery. Reopen this project before saving.');
        this.active = { root, file, records: [], version: 2 };
        // Only map-property undo needs parsed before-values. Journals always
        // retain the original bytes, including Lua comments and formatting.
        if (captureValues) this.active.beforeValues = new Map();
        return this.active;
    }

    static beforeWrite(fs, file, data) {
        if (!this.internal) this.beforeMutation(file);
        const tx = this.active;
        if (!tx || this.internal) return;
        const { path } = this.io();
        const relative = path.relative(tx.root, path.resolve(file)).replace(/\\/g, '/');
        if (relative.startsWith('.ironmoon/') || relative.startsWith('..') || path.isAbsolute(relative)) return;
        // SaveAll's 2D author data. Other tools retain their own persistence.
        if (!this.isAuthorName(relative)) return;
        const target = this.target(tx.root, relative);
        const written = this.digest(data);
        const existing = tx.records.find(record => record.file === relative);
        if (existing?.writtenVersions.includes(written)) return;
        if (!existing && tx.beforeValues && fs.existsSync(target)) {
            tx.beforeValues.set(relative, this.authorFiles().read(fs, target));
            this.beforeMutation(target);
        }
        const record = existing ? { file: relative, written } : {
            file: relative, previous: fs.existsSync(target) ? fs.readFileSync(target).toString('base64') : null,
            writtenVersions: [written],
        };
        // Each before-image is appended and flushed once, before its author file
        // can change. A crash can leave only an uncommitted final record fragment.
        if (!fs.existsSync(tx.file)) {
            const before = this.internal;
            this.internal = true;
            try { this.io().atomic(fs, tx.file, '{"version":2,"format":"jsonl"}\n', 'utf8'); }
            finally { this.internal = before; }
        }
        const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0);
        const fd = fs.openSync(tx.file, flags);
        try {
            if (!fs.fstatSync(fd).isFile()) throw new Error('Save journal is not a regular file.');
            fs.writeFileSync(fd, JSON.stringify(record) + '\n', 'utf8');
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        if (existing) existing.writtenVersions.push(written);
        else tx.records.push(record);
    }

    static readJournal(text) {
        const newline = text.indexOf('\n');
        if (newline < 0) return JSON.parse(text); // Existing v1 atomic journals.
        const header = JSON.parse(text.slice(0, newline));
        if (header.version !== 2 || header.format !== 'jsonl') return JSON.parse(text);
        const lines = text.slice(newline + 1).split('\n');
        lines.pop(); // Without the final newline this record never authorized a write.
        const records = [];
        for (const line of lines.filter(Boolean)) {
            const record = JSON.parse(line);
            if (Object.hasOwn(record, 'previous')) records.push(record);
            else {
                const existing = records.find(entry => entry.file === record.file);
                if (!existing?.writtenVersions || !/^[a-f0-9]{64}$/.test(record.written || '')) {
                    throw new Error('Invalid author save version record.');
                }
                existing.writtenVersions.push(record.written);
            }
        }
        return { version: 1, records };
    }

    static restore(root, journal) {
        const { fs, atomic } = this.io();
        if (journal.version !== 1 || !Array.isArray(journal.records)) throw new Error('Invalid author save journal.');
        const records = journal.records.map(record => {
            const target = this.target(root, record.file);
            if (record.previous !== null && (typeof record.previous !== 'string'
                || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.previous))) {
                throw new Error('Invalid author backup contents.');
            }
            const versions = record.writtenVersions;
            if (versions !== undefined && (!Array.isArray(versions) || !versions.length
                || versions.some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)))) {
                throw new Error('Invalid author save versions.');
            }
            const previous = record.previous === null ? null : this.digest(Buffer.from(record.previous, 'base64'));
            const unchanged = () => !versions || this.fingerprint(target) === previous
                || versions.includes(this.fingerprint(target));
            if (!unchanged()) throw this.conflict([record.file]);
            return { target, previous: record.previous, unchanged, file: record.file };
        });
        this.internal = true;
        try {
            for (const record of records.reverse()) {
                if (!record.unchanged()) throw this.conflict([record.file]);
                if (record.previous === null) {
                    if (fs.existsSync(record.target)) fs.unlinkSync(record.target);
                    this.afterDelete(record.target);
                } else atomic(fs, record.target, Buffer.from(record.previous, 'base64'));
            }
        } finally { this.internal = false; }
    }

    static end(tx, success) {
        if (this.active !== tx) throw new Error('Author save transaction changed.');
        try {
            if (success) this.assertSources(tx.root);
            if (!success) this.restore(tx.root, { version: 1, records: tx.records });
            this.archive(tx.root, tx.file, success ? 'backup' : 'rolled-back');
        } catch (error) {
            // A failed commit marker must not leave a reported success that a
            // later startup rolls back. Keep the journal if rollback also fails.
            if (success) this.restore(tx.root, { version: 1, records: tx.records });
            throw error;
        } finally { this.active = null; }
    }

    static recover(root) {
        const { fs, path } = this.io();
        const file = path.join(this.folder(root), 'transaction.json');
        if (!fs.existsSync(file)) return false;
        this.restore(root, this.readJournal(fs.readFileSync(file, 'utf8')));
        this.archive(root, file, 'recovered-save');
        return true;
    }

    static fingerprint(file) {
        const { fs } = this.io();
        try { return this.digest(fs.readFileSync(file)); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }

    static snapshot(controller) {
        if (this.active || !controller.projectLoaded || !controller.currentProject
            || !IronmoonDefoldBridge.forController(controller)) return;
        const { fs, path } = this.io(), root = controller.currentProject.path;
        controller.verifyProjectOwnership(controller.captureProjectOwnership(), { requireWrite: true });
        if(typeof IronmoonFormDrafts!=='undefined')IronmoonFormDrafts.persist(controller);
        const files = {};
        const add = (name, data) => { files[this.physicalName(root, name)] = data; };
        const tilemap = controller.tilemapManager;
        const editor = controller.eventManager?.eventEditor;
        const draft = editor?.hasUncommittedChanges?.() ? editor.currentEvent : null;
        if (tilemap?.currentMap && (tilemap.isMapDirty() || draft)) {
            const map = JSON.parse(JSON.stringify(tilemap.getPersistedMapData()));
            if (draft) {
                const recovered = JSON.parse(JSON.stringify(draft));
                let index = map.events.findIndex(event => event?.id === draft.id);
                if (editor.needsInitialCommit && index >= 0) {
                    const used = new Set(map.events.filter(Boolean).map(event => event.id));
                    let next = 1;
                    while (used.has(next) || map.events[next]) next++;
                    recovered.id = next;
                    index = next;
                }
                map.events[index >= 0 ? index : draft.id] = recovered;
            }
            add(`data/Map${String(tilemap.currentMap.id).padStart(3, '0')}.json`, map);
        }
        const database = controller.databaseManager, dirty = database.getDirtyKeys();
        for (const [key, file] of database.dataFiles) {
            if (dirty.includes(key)) add(`data/${file}`, database.data[key]);
        }
        if (dirty.includes('editorNames')) add('data/Database.names.json', database.data.editorNames);
        if (controller.isProjectDirty()) {
            const { path: ignored, maps, ...project } = controller.currentProject;
            add('project.rpgreactor', project);
            add('data/MapInfos.json', maps);
        }
        const file = path.join(this.folder(root), 'recovery.json');
        if (!Object.keys(files).length) {
            if (fs.existsSync(file)) this.archive(root, file, 'previous-draft');
            controller._ironmoonRecoveryBases = {};
            return;
        }
        const previousBases = controller._ironmoonRecoveryBases || {}, bases = {};
        for (const name of Object.keys(files)) {
            bases[name] = this.sources?.root === fs.realpathSync(root)
                ? (this.sources.versions[name] ?? null)
                : Object.hasOwn(previousBases, name) ? previousBases[name] : this.fingerprint(this.target(root, name));
        }
        const state = JSON.stringify({ files, bases });
        if (controller._ironmoonRecoveryState === state && fs.existsSync(file)) return;
        this.writeInternal(file, { version: 2, time: new Date().toISOString(), files, bases });
        controller._ironmoonRecoveryState = state;
        controller._ironmoonRecoveryBases = bases;
    }

    static async offerRecovery(root) {
        const { fs, path } = this.io();
        const file = path.join(this.folder(root), 'recovery.json');
        if (!fs.existsSync(file)) return false;
        let saved, records;
        try {
            saved = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!saved || ![1, 2].includes(saved.version) || !saved.files
                || typeof saved.files !== 'object' || Array.isArray(saved.files)) {
                throw new Error('Invalid author recovery snapshot.');
            }
            if (saved.version === 2 && (!saved.bases || typeof saved.bases !== 'object' || Array.isArray(saved.bases))) {
                throw new Error('Missing author recovery base versions.');
            }
            records = Object.entries(saved.files).map(([name, data]) => {
                const target = this.target(root, name);
                if (this.authorFiles().resolve(target, fs, path) !== target) {
                    throw new Error('Recovery snapshot uses a different author file format.');
                }
                return [target, JSON.stringify(data)];
            });
        } catch (error) {
            // Optional drafts must not make intact author files unavailable.
            // An incomplete transaction is separate and still fails closed in recover().
            try { this.archive(root, file, 'invalid-draft'); }
            catch (archiveError) { console.error('Could not archive invalid recovery draft:', archiveError); }
            await RRDialog.alert?.(`恢复副本无法读取，已保留副本并打开已保存的工程：\n${error.message}`,
                { title: '恢复副本', kind: 'warning' });
            return false;
        }
        if (saved.version === 1) {
            this.archive(root, file, 'unversioned-draft');
            await RRDialog.alert?.('旧恢复副本没有文件版本记录，已保留副本并打开已保存的工程。', { title: '恢复未保存编辑' });
            return false;
        }
        const conflicts = () => Object.keys(saved.files).filter(name => {
            const base = saved.bases[name];
            return !(base === null || typeof base === 'string' && /^[a-f0-9]{64}$/.test(base))
                || this.fingerprint(this.target(root, name)) !== base;
        });
        const preserveConflict = async names => {
            this.archive(root, file, 'conflicting-draft');
            await RRDialog.alert?.(`以下文件已经更新，旧恢复副本已另存，当前文件保持不变：\n${names.join('\n')}`,
                { title: '恢复版本冲突', kind: 'warning' });
            return false;
        };
        const changed = conflicts();
        if (changed.length) return preserveConflict(changed);
        const time = saved.time ? new Date(saved.time).toLocaleString('zh-CN') : '';
        const restore = await RRDialog.confirm(`发现 ${time} 的未保存编辑，是否恢复？\n恢复前会备份当前文件。选择取消会保留恢复副本。`,
            { title: '恢复未保存编辑', ok: '恢复编辑', cancel: '暂不恢复' });
        if (restore) {
            const changedWhileAsking = conflicts();
            if (changedWhileAsking.length) return preserveConflict(changedWhileAsking);
            const tx = this.begin(root);
            try {
                for (const [target, data] of records) this.authorFiles().writeAtomic(fs, target, data, 'utf8');
                this.end(tx, true);
            } catch (error) {
                if (this.active === tx) this.end(tx, false);
                throw error;
            }
        }
        this.archive(root, file, restore ? 'restored-draft' : 'retained-draft');
        return restore;
    }

    static start(controller) {
        if (controller._ironmoonRecoveryTimer) clearInterval(controller._ironmoonRecoveryTimer);
        controller._ironmoonRecoveryState = null;
        controller._ironmoonRecoveryBases = {};
        controller._ironmoonRecoveryTimer = setInterval(() => {
            try { this.snapshot(controller); }
            catch (error) {
                console.error('Ironmoon recovery snapshot failed:', error);
                controller.uiManager.showMapNote?.(`自动恢复副本写入失败：${error.message}`);
            }
        }, 5000);
    }

    static finish(controller) {
        clearInterval(controller._ironmoonRecoveryTimer);
        controller._ironmoonRecoveryTimer = null;
        if (!controller.currentProject) return;
        const { path } = this.io(), root = controller.currentProject.path;
        this.archive(root, path.join(root, '.ironmoon', 'recovery.json'), 'closed-draft');
        this.sources = null;
    }
}
if (typeof window !== 'undefined') window.IronmoonProjectSafety = IronmoonProjectSafety;
if (typeof module !== 'undefined' && module.exports) module.exports = IronmoonProjectSafety;

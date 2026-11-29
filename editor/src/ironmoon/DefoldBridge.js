// Ironmoon author projects opt into Defold; ordinary Reactor projects stay unchanged.
class IronmoonDefoldBridge {
    static authorFiles() {
        return typeof IronmoonAuthorFiles !== 'undefined' ? IronmoonAuthorFiles : require('./AuthorFiles.js');
    }

    static isProject(projectPath, fs = require('fs'), path = require('path')) {
        return !!projectPath && (fs.existsSync(path.join(projectPath, 'ironmoon.project.lua'))
            || fs.existsSync(path.join(projectPath, 'ironmoon.project.json')));
    }

    static readConfig(projectPath, fs = require('fs'), path = require('path'), overrideRoot) {
        const config = this.authorFiles().read(fs, path.join(projectPath, 'ironmoon.project.json'));
        const localPath = path.join(projectPath, '.ironmoon', 'local.json');
        if (fs.existsSync(localPath)) {
            const local = JSON.parse(fs.readFileSync(localPath, 'utf8').replace(/^\uFEFF/, ''));
            if (typeof local.defoldRoot === 'string') config.defoldRoot = local.defoldRoot;
        }
        if(overrideRoot!==undefined)config.defoldRoot=overrideRoot;
        if (config.version !== 1 || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(config.id || '')
            || !/^[A-Za-z0-9_-]{1,48}$/.test(config.qaNamespace || '')
            || typeof config.defoldRoot !== 'string' || !config.defoldRoot
            || (config.authoringMode ?? 'overworld') !== 'overworld'
            || (config.output || 'maps/reactor_generated') !== 'maps/reactor_generated') {
            throw new Error('Invalid connected game configuration.');
        }
        const root = path.resolve(projectPath, config.defoldRoot);
        const runner = path.join(root, 'tools', 'run_reactor_map.ps1');
        if (!fs.existsSync(path.join(root, 'game.project')) || !fs.existsSync(runner)) {
            throw new Error('The configured Defold project or map runner does not exist.');
        }
        return { ...config, defoldRoot: root, runner };
    }

    static freshId(prefix) {
        return prefix + '_' + require('crypto').randomUUID().replace(/-/g, '');
    }

    static validateAudio(projectPath, extension, bytes, dependencies = {}) {
        const config = dependencies.config || this.readConfig(projectPath);
        const execute = dependencies.execFileSync || require('child_process').execFileSync;
        let output;
        try {
            output = execute('python', ['-I', '-B', '-X', 'utf8',
                require('path').join(config.defoldRoot, 'tools', 'reactor_media.py'), '--check-audio', extension],
                { cwd: config.defoldRoot, input: Buffer.from(bytes), encoding: 'utf8',
                    windowsHide: true, shell: false, stdio: 'pipe', timeout: 30000, maxBuffer: 256 * 1024 });
        } catch (error) {
            throw new Error(`音频未导入：${error.stderr?.toString().trim() || error.message}`);
        }
        const result = JSON.parse(output);
        if (result.version !== 1 || result.valid !== true || !Number.isFinite(result.duration)
            || result.duration <= 0 || result.duration >= 86400) throw new Error('音频校验接口结果无效，未导入。');
        return result;
    }

    static async inspect(projectPath, profile = false, overrideRoot) {
        const path = require('path'),config = this.readConfig(projectPath,require('fs'),path,overrideRoot);
        const execFile = require('child_process').execFile;
        return new Promise((resolve, reject) => {
            execFile('python', ['-I', '-X', 'utf8', path.join(config.defoldRoot, 'tools', 'import_rpgmaker_maps.py'),
                '--project', projectPath, profile ? '--editor-profile' : '--editor-status'],
                { cwd: config.defoldRoot, windowsHide: true, shell: false, encoding: 'utf8',
                    timeout: 60000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
                    if (error) return reject(new Error(stderr.trim() || error.message));
                    try {
                        const report=JSON.parse(stdout);
                        if(profile){
                            const settings=require('fs').readFileSync(path.join(config.defoldRoot,'game.project'),'utf8');
                            report.capabilities={...report.capabilities,world_zoom:this.worldZoomSetting(settings)};
                        }
                        resolve(report);
                    } catch (e) { reject(e); }
                });
        });
    }

    static worldZoomSetting(text) {
        let section='',zoom=0;
        for(const source of String(text).replace(/^\uFEFF/,'').split(/\r?\n/)){
            const line=source.trim(),heading=/^\[([^\]]+)\]/.exec(line);
            if(heading){section=heading[1];continue;}
            if(section!=='world')continue;
            const setting=/^zoom\s*=\s*([^;#]*)/.exec(line);
            if(setting)zoom=Number(setting[1].trim());
        }
        // Match the game's configured exploration zoom; zero selects the map's default.
        return Number.isFinite(zoom)&&zoom>0?Math.max(1,Math.min(3,Math.floor(zoom))):0;
    }

    static mapZoomReference(profile,map) {
        if(!profile)return 1;
        const override=Number(profile.capabilities?.world_zoom);
        if(Number.isFinite(override)&&override>0)return Math.max(1,Math.min(3,Math.floor(override)));
        let properties=map?.ironmoon;
        const note=/<ironmoon>([\s\S]*?)<\/ironmoon>/i.exec(map?.note||'');
        if(note){try{properties=JSON.parse(note[1]);}catch(_){/* Invalid author data is reported by validation. */}}
        const value=Number(properties?.exploration_zoom);
        return Number.isInteger(value)&&value>=1&&value<=3?value:2;
    }

    static referenceCatalog(report) {
        if (report?.version !== 1) throw new Error('Unsupported game reference catalog.');
        const references = {};
        for (const type of ['actors', 'items', 'weapons', 'armors', 'troops']) {
            const entries = report.references?.[type], seen = new Set();
            if (!Array.isArray(entries)) throw new Error('Missing game references: ' + type);
            references[type] = entries.map(entry => {
                if (typeof entry?.id !== 'string' || !entry.id || entry.id.length > 128
                    || typeof entry.name !== 'string' || seen.has(entry.id)) throw new Error('Invalid game reference: ' + type);
                seen.add(entry.id);
                if (entry.source && (typeof entry.source.file !== 'string'
                    || !/^main\/[A-Za-z0-9_/-]+\.lua$/.test(entry.source.file)
                    || entry.source.line !== undefined && (!Number.isInteger(entry.source.line) || entry.source.line < 1))) {
                    throw new Error('Invalid game reference source: ' + entry.id);
                }
                if (entry.price !== undefined && (!['items', 'weapons', 'armors'].includes(type)
                    || !Number.isInteger(entry.price) || entry.price < 0 || entry.price > 99999999)) {
                    throw new Error('Invalid game reference price: ' + entry.id);
                }
                return { id: entry.id, name: entry.name, ...(entry.source ? { source: { ...entry.source } } : {}),
                    ...(entry.price !== undefined ? { price: entry.price } : {}) };
            });
        }
        return references;
    }

    static commandDefinitions(profile) {
        const schema = profile?.command_schema;
        if (schema?.version !== 1 || !Array.isArray(schema.commands)) {
            throw new Error('游戏指令接口版本不匹配，请更新游戏工作区。');
        }
        const names = new Set(), types = new Set(['string', 'multiline_string', 'number', 'boolean', 'select']);
        for (const command of schema.commands) {
            if (!/^[a-z][a-z0-9_]*$/.test(command?.name || '') || names.has(command.name)
                || typeof command.text !== 'string' || !Array.isArray(command.args)) throw new Error('Invalid game command schema.');
            names.add(command.name);
            const args = new Set();
            for (const arg of command.args) {
                if (!/^[a-z][a-z0-9_]*$/.test(arg?.name || '') || args.has(arg.name)
                    || !types.has(arg.type) || typeof arg.text !== 'string' || typeof arg.default !== 'string'
                    || !Array.isArray(arg.options) || !Array.isArray(arg.values)
                    || arg.options.length !== arg.values.length
                    || [...arg.options, ...arg.values].some(value => typeof value !== 'string')) {
                    throw new Error('Invalid game command argument: ' + command.name);
                }
                args.add(arg.name);
            }
        }
        return JSON.parse(JSON.stringify(schema.commands));
    }

    static argumentVisible(argument, values) {
        return Object.entries(argument.visible_when || {}).every(([key, allowed]) =>
            allowed.includes(String(values[key] ?? '')));
    }

    static operationSummary(controller, name, values = {}) {
        const definition = controller?.ironmoonProfile?.command_schema?.commands?.find(command => command.name === name);
        if (!definition) return null;
        const fields = definition.summary || definition.args.map(arg => arg.name);
        const parts = [];
        for (const key of fields) {
            const arg = definition.args.find(argument => argument.name === key);
            const raw = values[key] ?? arg?.default;
            if (!arg || raw === undefined || raw === '' || !this.argumentVisible(arg, values)) continue;
            if (arg.type === 'boolean') {
                if (String(raw) === 'true') parts.push(arg.text);
                continue;
            }
            let value = String(raw);
            if(name==='consequence'&&key==='effect_id')
                value=controller.databaseManager?.data?.system?.ironmoonWorld?.effects?.find(e=>e.id===value)?.name||value;
            if (key === 'target') value = this.targetChoices(controller, value).find(([id]) => id === value)?.[1] || value;
            else if (arg.type === 'select') value = arg.options[arg.values.indexOf(value)] || value;
            if (key === 'seconds') value += ' 秒';
            else if (!['target', 'mode', 'action', 'text', 'seconds'].includes(key)) value = `${arg.text}：${value}`;
            parts.push(value.length > 60 ? value.slice(0, 57) + '…' : value);
        }
        return { name: definition.text, description: parts.join(' · ') };
    }

    static async inspectCatalog(projectPath) {
        const config = this.readConfig(projectPath), path = require('path');
        return new Promise((resolve, reject) => {
            require('child_process').execFile('python', ['-I', '-B', '-X', 'utf8',
                path.join(config.defoldRoot, 'tools', 'import_rpgmaker_maps.py'), '--game-catalog'],
                { cwd: config.defoldRoot, windowsHide: true, shell: false, encoding: 'utf8',
                    timeout: 30000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
                    if (error) return reject(new Error(stderr.trim() || error.message));
                    try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
                });
        });
    }

    static async refreshReferences(controller, dependencies = {}) {
        const project = controller.currentProject;
        if (!project || !controller.ironmoonProfile) throw new Error('工程指令目录尚不可用，请先处理打开工程时的诊断。');
        const generation = controller._ironmoonCatalogRefresh = (controller._ironmoonCatalogRefresh || 0) + 1;
        if (typeof IronmoonProjectSafety !== 'undefined') IronmoonProjectSafety.assertSources(project.path);
        const report = await (dependencies.inspectCatalog || (path => this.inspectCatalog(path)))(project.path);
        if (controller.currentProject !== project || controller._ironmoonCatalogRefresh !== generation) return false;
        if (typeof IronmoonProjectSafety !== 'undefined') IronmoonProjectSafety.assertSources(project.path);
        const references = this.referenceCatalog(report);
        controller.ironmoonProfile = { ...controller.ironmoonProfile, references };
        controller.uiManager?.showMapNote?.('游戏引用已从当前 Lua 工作区刷新；地图和未保存草稿保持不变。');
        return true;
    }

    static locateSource(projectPath, source, dependencies = {}) {
        const fs = dependencies.fs || require('fs'), path = dependencies.path || require('path');
        if (!source || !/^main\/[A-Za-z0-9_/-]+\.lua$/.test(source.file || '')) throw new Error('Invalid Lua source location.');
        const config = this.readConfig(projectPath, fs, path);
        const root = fs.realpathSync(config.defoldRoot), file = fs.realpathSync(path.join(root, source.file));
        const relative = path.relative(root, file);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.statSync(file).isFile()) {
            throw new Error('Source location escaped the configured game.');
        }
        const shell = dependencies.shell || (typeof nw !== 'undefined' ? nw.Shell : null);
        if (!shell?.showItemInFolder) throw new Error('当前环境不能定位文件。来源路径已显示，可在代码编辑器中打开。');
        shell.showItemInFolder(file);
        return file;
    }

    static async validate(controller, showSuccess = false) {
        const project = controller.currentProject;
        const generation = controller._ironmoonValidation = (controller._ironmoonValidation || 0) + 1;
        try {
            const report = await this.inspect(project.path);
            if (controller.currentProject !== project || controller._ironmoonValidation !== generation) return false;
            controller.ironmoonStatus = report;
            if (report.valid === false) throw new Error(report.error || '作者内容校验失败。');
            controller.ironmoonDiagnostic = '';
            if (showSuccess) controller.uiManager.showMapNote?.(`Defold 校验通过：${report.maps} 张地图，${report.events} 个事件`);
            return true;
        } catch (error) {
            if (controller.currentProject !== project || controller._ironmoonValidation !== generation) return false;
            controller.ironmoonDiagnostic = error.message;
            controller.ironmoonStatus = { ...controller.ironmoonStatus, valid: false, export: 'invalid', error: error.message };
            controller.uiManager.showMapNote?.(`Defold 校验未通过：${error.message}`, 15000, true);
            if (showSuccess && typeof RRDialog !== 'undefined') await RRDialog.alert(error.message,
                { title: '工程数据校验', kind: 'error' });
            return false;
        }
    }

    static invalidateStatus(controller) {
        controller._ironmoonValidation = (controller._ironmoonValidation || 0) + 1;
        const previous = controller.ironmoonStatus;
        controller.ironmoonStatus = { export: 'unknown',
            default_start: previous?.default_start, author_start: previous?.author_start };
        controller.ironmoonDiagnostic = '';
    }

    static forController(controller) {
        return this.isProject(controller?.currentProject?.path);
    }

    static initializeEvent(event, prefix = null) {
        event.ironmoonId ||= prefix || this.freshId('event');
        for (const [index, page] of (event.pages || []).entries()) {
            page.ironmoonId ||= prefix ? `page_${index + 1}` : this.freshId('page');
        }
        return event;
    }

    static initializeMap(map, projectPath) {
        const config = this.authorFiles().read(require('fs'), require('path').join(projectPath, 'ironmoon.project.json'));
        for (const event of (map.events || []).filter(Boolean)) {
            // Match the importer's legacy identity until the author first saves it.
            this.initializeEvent(event, `reactor_${config.id}_${map.id}:event_${event.id}`);
        }
        this.ensureIdentities(map);
    }

    static async sceneReferences(controller, overrides = [], commonEvents = null, options = {}) {
        const project = controller.currentProject;
        const live = () => JSON.stringify({project:controller.currentProject,
            map:controller.tilemapManager?.currentMap || controller.eventManager?.currentMap,
            commons:this.commonEvents(controller),draft:controller.eventManager?.eventEditor?.currentEvent});
        const liveBefore = live();
        const fs = require('fs'), paths = require('path');
        const infos = controller.currentProject.maps || this.authorFiles().read(fs,paths.join(project.path,'data/MapInfos.json'));
        await this.authorFiles().preload((infos || []).filter(Boolean)
            .map(info=>paths.join(project.path,'data',`Map${String(info.id).padStart(3,'0')}.json`)));
        if (controller.currentProject !== project || live() !== liveBefore) throw new Error('检查期间作者内容发生变化，请重试。');
        const stamp = () => JSON.stringify({maps:this.authorMaps(controller),commons:this.commonEvents(controller),
            draft:controller.eventManager?.eventEditor?.currentEvent});
        const before = stamp();
        const maps = this.authorMaps(controller);
        for (const map of overrides) {
            const index = maps.findIndex(value => value.id === map.id);
            if (index < 0) maps.push(map); else maps[index] = map;
        }
        const editor = controller.eventManager?.eventEditor;
        const current = controller.tilemapManager?.currentMap || controller.eventManager?.currentMap;
        const view = { maps: maps.map(map => ({ id: map.id, events: [
            ...(map.events || []), ...(options.drafts !== false && map.id === current?.id && editor?.isOpen?.() ? [editor.currentEvent] : [])
        ].filter(Boolean).map(event => ({ id:event.id, ironmoonId:event.ironmoonId,
            pages:(event.pages || []).map(page => ({list:(page.list || []).map(row =>
                ({...row,indent:row.indent ?? 0,parameters:row.parameters || []}))})) })) })),
            commons:(commonEvents || this.commonEvents(controller)).filter(Boolean)
                .map(event => ({id:event.id,trigger:event.trigger || 0,list:event.list || []})) };
        if (!view.maps.some(map => map.events.some(event => event.pages.some(page => page.list.length)))
            && !view.commons.some(event => event.list.length)) return [];
        const config = this.readConfig(controller.currentProject.path), path = require('path');
        const response = await new Promise((resolve, reject) => {
            const child = require('child_process').execFile(process.env.IRONMOON_LUA_EXECUTABLE || 'luajit',
                [path.join(this.authorFiles().editorRoot(),'tools/backend_cli.lua'),
                    '--game-root',config.defoldRoot,'--request'],
                {windowsHide:true,shell:false,encoding:'utf8',timeout:60000,maxBuffer:32*1024*1024},
                (error, stdout, stderr) => {
                    try {
                        const reply = JSON.parse(stdout);
                        if (error || !reply.ok) throw new Error(reply.error?.message || stderr || error?.message);
                        resolve(reply.result);
                    } catch (problem) { reject(problem); }
                });
            child.stdin.end(JSON.stringify({id:1,version:1,method:'author.references',params:{view,locations:options.locations === true}}));
        });
        if (response.version !== 1 || !Array.isArray(response.references)) throw new Error('Invalid scene reference contract.');
        if (controller.currentProject !== project || stamp() !== before) throw new Error('检查期间作者内容发生变化，请重试。');
        return response.references.map(ref => ({...ref, label: ref.source.common
            ? `公共事件 #${ref.source.common}（地图 #${ref.invoker.map} / 事件 #${ref.invoker.event}）`
            : `地图 #${ref.source.map} / ${maps.find(map => map.id === ref.source.map)?.events
                ?.find(event => event?.id === ref.source.event)?.name || ref.source.event} / 页 ${ref.source.page}`}));
    }

    static referencesTarget(ref, map, event) {
        if (ref.value === 0) return ref.invoker.map === map.id && ref.invoker.event === event.id;
        return (ref.maps.includes(map.id) || ref.maps.includes('?'))
            && (ref.value === event.id || ref.value === event.ironmoonId);
    }

    static async deletionReferences(controller, map, ids) {
        const removed = new Set(ids), targets = (map.events || []).filter(event => event && removed.has(event.id));
        const refs = await this.sceneReferences(controller,[map]);
        return refs.filter(ref => !(ref.invoker.map === map.id && removed.has(ref.invoker.event))
            && targets.some(event => this.referencesTarget(ref,map,event)));
    }

    static async copyEvent(event, nextId = event.id, controller = null, sourceMapId = null, moving = false) {
        const oldId = event.ironmoonId, oldNumber = event.id;
        const newId = moving ? oldId : this.freshId('event'), changes = [];
        if ((event.pages || []).some(page => this.eventReferences(page.list).length
            || (page.list || []).some(row => row.code === 117))) {
            if (!controller || sourceMapId == null) throw new Error('复制事件需要明确的作者工程和来源地图。');
            const map = this.authorMaps(controller).find(map => map.id === sourceMapId);
            if (!map) throw new Error('来源地图已不存在，复制已停止。');
            const view = {...map,events:[...(map.events || []).filter(other => other?.id !== event.id),event]};
            const refs = await this.sceneReferences(controller,[view],null,{drafts:false});
            for (const ref of refs.filter(ref => ref.invoker.map === sourceMapId && ref.invoker.event === oldNumber)) {
                if (ref.value !== oldId && ref.value !== oldNumber) continue;
                const applies = ref.maps.includes(sourceMapId), unknown = ref.maps.includes('?');
                if (!applies && !unknown) continue;
                if (unknown || ref.maps.some(id => id !== sourceMapId) || ref.source.common) {
                    throw new Error('此引用可能在多张地图或公共事件中指向不同角色，无法安全复制；请将自身引用改为“本事件”。');
                }
                if (!ref.path) continue;
                const parameters = event.pages[ref.source.page-1].list[ref.index-1].parameters;
                const holder = ref.path.length === 2 ? parameters[ref.path[0]-1] : parameters;
                changes.push([holder,ref.path.length === 2 ? ref.path[1] : ref.path[0]-1,
                    ref.value === oldId ? newId : nextId]);
            }
        }
        event.ironmoonId = newId;
        if (!moving) for (const page of event.pages || []) page.ironmoonId = this.freshId('page');
        for (const [holder,key,value] of changes) holder[key] = value;
        return event;
    }

    static async copyMapEvents(map, commonEvents = [], controller = null) {
        const owned = new Set((map.events || []).filter(Boolean).map(event => event.ironmoonId));
        const pending = commonEvents.filter(event => event?.trigger).map(event => event.id), visited = new Set();
        const enqueue = list => { for (const row of list || []) if (row.code === 117) pending.push(row.parameters?.[0]); };
        for (const event of (map.events || []).filter(Boolean)) for (const page of event.pages || []) enqueue(page.list);
        while (pending.length) {
            const id = pending.pop();
            if (visited.has(id)) continue;
            visited.add(id);
            const common = commonEvents.find(event => event?.id === id);
            if (!common) continue;
            if (this.eventReferences(common.list).some(ref => owned.has(ref.value))) throw new Error(
                `公共事件 #${id} 直接指向原地图 NPC。复制已停止；请先把相关演出放到地图事件中，或在公共事件中使用“本事件”。`);
            enqueue(common.list);
        }
        const identities = new Map();
        for (const event of (map.events || []).filter(Boolean)) {
            const old = event.ironmoonId;
            if (old) identities.set(old, this.freshId('event'));
        }
        const changes = [];
        if ((map.events || []).some(event => event?.pages?.some(page => this.eventReferences(page.list).length))) {
            if (!controller) throw new Error('复制地图需要明确的作者工程。');
            const refs = await this.sceneReferences(controller,[map],commonEvents,{drafts:false});
            for (const ref of refs) {
                if (ref.source.map !== map.id || !identities.has(ref.value)) continue;
                if (!ref.maps.includes(map.id) && !ref.maps.includes('?')) continue;
                if (ref.maps.some(id => id !== map.id)) throw new Error('此角色引用经过不确定的地图路径，无法安全复制地图。');
                const event = map.events.find(event => event?.id === ref.source.event);
                const p = event.pages[ref.source.page-1].list[ref.index-1].parameters;
                changes.push([p[ref.path[0]-1],ref.path[1],identities.get(ref.value)]);
            }
        }
        for (const event of (map.events || []).filter(Boolean)) {
            event.ironmoonId = identities.get(event.ironmoonId) || this.freshId('event');
            for (const page of event.pages || []) page.ironmoonId = this.freshId('page');
        }
        for (const [holder,key,value] of changes) holder[key] = value;
    }

    static clipboardContext(controller) {
        const project = controller?.currentProject || controller?.getCurrentProject?.();
        return { project: project?.path ? require('path').resolve(project.path) : null,
            map: (controller?.tilemapManager?.currentMap || controller?.eventManager?.currentMap)?.id ?? null };
    }

    static targetChoices(controller, current = 'player') {
        current ||= 'player';
        const options = [['player', '玩家'], ['this', '本事件']];
        const map = controller?.tilemapManager?.currentMap || controller?.eventManager?.currentMap;
        const editor = controller?.eventManager?.eventEditor;
        const events = (map?.events || []).filter(Boolean).slice();
        if (editor?.isOpen?.() && editor.currentEvent) {
            const index = events.findIndex(event => event.id === editor.currentEvent.id);
            if (index < 0) events.push(editor.currentEvent);
            else events[index] = editor.currentEvent;
        }
        for (const event of events) if (event.ironmoonId && event.pages?.some(page =>
            page.image?.characterName || page.image?.tileId)) {
            options.push([event.ironmoonId, `#${event.id} ${event.name || '未命名角色'}`]);
        }
        if (!options.some(([value]) => value === current)) options.push([current, '原目标当前不可用（保留旧值）']);
        return options;
    }

    static checkClipboard(context, controller, lists, pages = []) {
        if (!this.forController(controller)) return;
        const target = this.clipboardContext(controller);
        const sameProject = context?.project && require('path').resolve(context.project).toLowerCase() === target.project.toLowerCase();
        const local = lists.some(list => this.eventReferences(list).length > 0);
        if (local && (!sameProject || context.map !== target.map)) {
            throw new Error('这份复制内容引用了原地图中的 NPC，不能直接粘贴到另一张地图。请在目标地图重新选择 NPC；纯对白和“本事件／玩家”不受此限制。');
        }
        // Numbers, media paths and plugin IDs have meaning only in their source project.
        const contextual = new Set([103,104,111,117,121,122,125,126,127,128,129,201,202,203,205,
            231,232,241,245,249,250,282,283,284,301,302,605,357]);
        const referenced = pages.some(page => Object.entries(page.conditions || {}).some(([key, value]) =>
            key.endsWith('Valid') && key !== 'selfSwitchValid' && value)
            || page.conditions?.ironmoon || page.image?.characterName || page.image?.tileId || page.moveType === 3)
            || lists.some(list => (list || []).some(row => contextual.has(row.code)
                || [311,312,314].includes(row.code) && (row.parameters?.[0] === 1 || row.parameters?.[1] > 0
                    || row.code !== 314 && row.parameters?.[3] === 1)
                || [101,401,405].includes(row.code) && this.messageReferences(row.parameters).length > 0));
        if (!sameProject && referenced) throw new Error(
            '这份复制内容包含工程编号或资源引用，不能按相同编号跨工程套用。请在目标工程重新选择引用；没有工程引用的对白、注释和等待仍可粘贴。');
    }

    static checkRouteClipboard(context, controller, commands) {
        if (!this.forController(controller)) return;
        const target = this.clipboardContext(controller);
        const sameProject = context?.project
            && require('path').resolve(context.project).toLowerCase() === target.project.toLowerCase();
        if (!sameProject && commands.some(command => [27, 28, 41, 44, 45].includes(command.code))) {
            throw new Error('这份路线包含原工程的开关或资源引用，不能按相同编号跨工程套用。请在目标工程重新选择引用；移动、转向和等待仍可粘贴。');
        }
    }

    static messageReferences(values) {
        const references = [];
        for (const text of Array.isArray(values) ? values : [values]) {
            if (typeof text !== 'string') continue;
            for (const match of text.matchAll(/\\\\|\\([VNP])\[(\d+)\]/gi)) {
                if (match[1]) references.push({ kind: match[1].toUpperCase(), id: Number(match[2]) });
            }
        }
        return references;
    }

    static authorMaps(controller) {
        const fs = require('fs'), path = require('path'), root = controller.currentProject.path;
        const infos = controller.currentProject.maps
            || this.authorFiles().read(fs, path.join(root, 'data/MapInfos.json'));
        const current = controller.tilemapManager?.currentMap || controller.eventManager?.currentMap;
        return (infos || []).filter(Boolean).map(info => {
            const map = current?.id === info.id ? current : this.authorFiles().read(fs,
                path.join(root, 'data', `Map${String(info.id).padStart(3, '0')}.json`));
            if (!map || typeof map !== 'object' || Array.isArray(map) || !Array.isArray(map.events)) {
                throw new Error(`地图 #${info.id} 数据损坏，无法可靠检查引用。`);
            }
            return { ...map, id: info.id };
        });
    }

    static databaseReferences(controller, type, ids) {
        if (type === 'commonEvents') return this.commonEventReferences(controller, ids);
        const wanted = new Set(ids), found = new Set();
        const add = (category, id, where) => {
            if (type === category && wanted.has(id)) found.add(`${where} → ${type} #${id}`);
        };
        const composed=(node,where)=>{
            if(!node)return;
            const conditions=typeof IronmoonStoryConditions!=='undefined'?IronmoonStoryConditions:require('./StoryConditions.js');
            for(const p of conditions.tests(node,[],0,controller.databaseManager?.data?.system?.ironmoonWorld))
                add({4:'actors',8:'items'}[p[0]],p[1],where);
        };
        for(const predicate of controller.databaseManager?.data?.system?.ironmoonWorld?.predicates||[])
            composed(predicate.expression,'命名资格 '+predicate.name);
        for(const effect of controller.databaseManager?.data?.system?.ironmoonWorld?.effects||[])
            composed(effect.when,'后果结算 '+effect.name);
        const scan = (list, where) => {
            for (const row of list || []) {
                const p = row.parameters || [], code = row.code;
                if ([126,127,128,129,282].includes(code)) add(
                    {126:'items',127:'weapons',128:'armors',129:'actors',282:'tilesets'}[code], p[0], where);
                if (code === 301 && p[0] === 0) add('troops', p[1], where);
                if (code === 302 || code === 605) add(['items','weapons','armors'][p[0]], p[1], where);
                if (code === 111) {
                    if(p[0]===100)composed(p[1],where);
                    add({4:'actors',8:'items',9:'weapons',10:'armors'}[p[0]], p[1], where);
                    if (p[0] === 4) add({4:'weapons',5:'armors'}[p[2]], p[3], where);
                }
                if (code === 122 && p[3] === 3) add(['items','weapons','armors','actors'][p[4]], p[5], where);
                if (type === 'actors' && [311,312,314].includes(code)) {
                    if (p[0] === 0 && p[1] > 0) add('actors', p[1], where);
                    else if (p[0] === 1) {
                        for (const id of wanted) add('actors', id, `${where}（变量选择队员）`);
                    }
                }
                if ([101,401,405].includes(code)) for (const ref of this.messageReferences(p)) {
                    if (ref.kind === 'N') add('actors', ref.id, where);
                }
            }
        };
        const editor = controller.eventManager?.eventEditor;
        const current = controller.tilemapManager?.currentMap || controller.eventManager?.currentMap;
        for (const map of this.authorMaps(controller)) {
            const where = `地图 #${map.id}`;
            add('tilesets', map.tilesetId, where);
            for (const entry of map.encounterList || []) add('troops', entry.troopId, where);
            const draft = map.id === current?.id && editor?.isOpen?.() ? editor.currentEvent : null;
            for (const event of [...(map.events || []), draft].filter(Boolean)) for (const [i, page] of (event.pages || []).entries()) {
                const label = `${where} / ${event.name || event.id} / 页 ${i + 1}`;
                if (page.conditions?.actorValid) add('actors', page.conditions.actorId, label);
                if (page.conditions?.itemValid) add('items', page.conditions.itemId, label);
                composed(page.conditions?.ironmoon,label);
                scan(page.list, label);
            }
        }
        for (const event of this.commonEvents(controller).filter(Boolean)) scan(event.list, `公共事件 #${event.id}`);
        for (const id of controller.databaseManager?.data?.system?.partyMembers || []) add('actors', id, '初始队伍');
        return [...found];
    }

    static resourceReferences(controller, folder, record) {
        const fs = require('fs'), path = require('path'), crypto = require('crypto');
        const root = controller.currentProject.path, found = new Set();
        const relative = record.relativePath.replace(/\\/g, '/'), stem = relative.replace(/\.[^.]+$/, '');
        const matches = value => typeof value === 'string'
            && value.replace(/\\/g, '/').replace(/\.(png|wav|ogg)$/i, '').toLowerCase() === stem.toLowerCase();
        const mediaId = folder.path === 'img/pictures'
            ? 'picture_' + crypto.createHash('sha256').update(relative).digest('hex').slice(0, 16)
            : folder.path.startsWith('audio/')
                ? 'audio_' + crypto.createHash('sha256').update(folder.id + '/' + stem).digest('hex').slice(0, 16) : null;
        const add = (category, value, where) => { if (folder.id === category && matches(value)) found.add(where); };
        const routes = (route, where) => {
            for (const row of route?.list || []) if (row.code === 41) add('characters', row.parameters?.[0], where);
        };
        const scan = (list, where) => {
            for (const row of list || []) {
                const p = row.parameters || [];
                if (row.code === 231) add('pictures', p[1], where);
                if (row.code === 284) add('parallaxes', p[0], where);
                const channel = {241:'bgm',245:'bgs',249:'me',250:'se'}[row.code];
                if (channel) add(channel, p[0]?.name, where);
                if (row.code === 205) routes(p[1], where);
                if (row.code === 357 && p[0] === 'Ironmoon' && mediaId
                    && (p[3]?.image === mediaId || p[3]?.cg === mediaId || p[3]?.sound === mediaId)) found.add(where);
            }
        };
        // Saved references count too: cancelling a database draft must not strand a deleted asset.
        const read = name => this.authorFiles().read(fs, path.join(root, 'data', name));
        const tilesets = [...(controller.databaseManager?.data?.tilesets || []), ...read('Tilesets.json')];
        for (const tileset of tilesets.filter(Boolean)) for (const name of tileset.tilesetNames || []) add('tilesets', name, `图块 #${tileset.id}`);
        const maps = this.authorMaps(controller);
        const infos = read('MapInfos.json');
        for (const info of infos.filter(Boolean)) maps.push({ ...read(`Map${String(info.id).padStart(3, '0')}.json`), id: info.id });
        const editor = controller.eventManager?.eventEditor;
        if (editor?.isOpen?.()) maps.push({ id: '事件草稿', events: [editor.currentEvent] });
        for (const map of maps) {
            const where = `地图 #${map.id}`;
            add('parallaxes', map.parallaxName, where);
            add('bgm', map.bgm?.name, where); add('bgs', map.bgs?.name, where);
            for (const event of (map.events || []).filter(Boolean)) for (const [i, page] of (event.pages || []).entries()) {
                const label = `${where} / ${event.name || event.id} / 页 ${i + 1}`;
                add('characters', page.image?.characterName, label);
                routes(page.moveRoute, label); scan(page.list, label);
            }
        }
        const common = [...this.commonEvents(controller),
            ...(fs.existsSync(this.authorFiles().resolve(path.join(root, 'data/CommonEvents.json'))) ? read('CommonEvents.json') : [])];
        for (const event of common.filter(Boolean)) scan(event.list, `公共事件 #${event.id}`);
        return [...found];
    }

    static eventReferences(list) {
        const references = [];
        const add = (parameters, key) => {
            const value = parameters[key];
            if (Number.isInteger(value) && value > 0) references.push({ parameters, key, value });
        };
        for (const command of list || []) {
            const p = command?.parameters;
            if (!Array.isArray(p)) continue;
            if (command.code === 205 || command.code === 203) add(p, 0);
            if (command.code === 203 && p[1] === 2) add(p, 2);
            if (command.code === 111 && p[0] === 6) add(p, 1);
            if (command.code === 122 && p[3] === 3 && p[4] === 5) add(p, 5);
            if (command.code === 357 && p[0] === 'Ironmoon' && p[3]?.target
                && !['this', 'player'].includes(p[3].target)) {
                references.push({ parameters: p[3], key: 'target', value: p[3].target });
            }
        }
        return references;
    }

    static commonEvents(controller) {
        const live = controller.databaseManager?.data?.commonEvents;
        if (Array.isArray(live)) return live;
        const fs = require('fs'), path = require('path');
        const file = this.authorFiles().resolve(path.join(controller.currentProject.path, 'data/CommonEvents.json'));
        return fs.existsSync(file) ? this.authorFiles().read(fs, file) : [];
    }

    static mapCommandLists(map, draft = null, excludedEvent = null) {
        const lists = [];
        const excluded = Array.isArray(excludedEvent) ? excludedEvent : [excludedEvent];
        for (const event of [...(map.events || []), ...(draft ? [draft] : [])]) {
            if (!event || excluded.includes(event.id)) continue;
            for (const [index, page] of (event.pages || []).entries()) {
                lists.push({ list: page.list || [], label: `地图 #${map.id} / ${event.name || '#' + event.id} / 页 ${index + 1}` });
            }
        }
        return lists;
    }

    // Allocation only: an unresolved numeric reference anywhere may reach this
    // map later. Reserve it; deletion/rewriting use the game's scene facts.
    static reservedEventReferences(controller, map) {
        const editor = controller.eventManager?.eventEditor;
        const draft = editor?.isOpen?.() && (!controller.eventManager.currentMap
            || controller.eventManager.currentMap.id === map.id) ? editor.currentEvent : null;
        const maps = this.authorMaps(controller).filter(other => other.id !== map.id);
        maps.push(map);
        const lists = maps.flatMap(other => this.mapCommandLists(other,other === map ? draft : null));
        for (const entry of this.commonEvents(controller).filter(Boolean)) {
            lists.push({list:entry.list || [],label:`公共事件 #${entry.id}`});
        }
        return lists.flatMap(entry => this.eventReferences(entry.list).map(ref => ({ ...ref, label: entry.label })));
    }

    static commonEventReferences(controller, ids) {
        const wanted = new Set(ids), found = [];
        const scan = (list, label) => {
            for (const command of list || []) {
                if (command.code === 117 && wanted.has(command.parameters?.[0])) {
                    found.push(`${label} → 公共事件 #${command.parameters[0]}`);
                }
            }
        };
        const fs = require('fs'), path = require('path'), root = controller.currentProject.path;
        const infos = controller.currentProject.maps
            || this.authorFiles().read(fs, path.join(root, 'data/MapInfos.json'));
        const current = controller.tilemapManager?.currentMap || controller.eventManager?.currentMap;
        const editor = controller.eventManager?.eventEditor;
        for (const info of infos || []) {
            if (!info) continue;
            const map = current?.id === info.id ? current : {
                ...this.authorFiles().read(fs, path.join(root, 'data', `Map${String(info.id).padStart(3, '0')}.json`)), id: info.id
            };
            const draft = current?.id === info.id && editor?.isOpen?.() ? editor.currentEvent : null;
            for (const entry of this.mapCommandLists(map, draft)) scan(entry.list, entry.label);
        }
        for (const entry of this.commonEvents(controller)) {
            if (entry && !wanted.has(entry.id)) scan(entry.list, `公共事件 #${entry.id} ${entry.name || ''}`);
        }
        return [...new Set(found)];
    }

    static async checkCrossMapMove(projectPath, sourceMapId, event, commonEvents = [], controller = null) {
        const fs = require('fs'), path = require('path');
        const source = this.authorFiles().read(fs, path.join(projectPath, 'data',
            `Map${String(sourceMapId).padStart(3, '0')}.json`));
        controller ||= {currentProject:{path:projectPath},databaseManager:{data:{commonEvents}}};
        const map = {...source,id:sourceMapId,events:[...(source.events || []).filter(other => other?.id !== event.id),event]};
        const references = await this.sceneReferences(controller,[map],commonEvents,{drafts:false});
        const own = new Set([0,event.id,event.ironmoonId]);
        const inbound = references.some(ref => !(ref.invoker.map === sourceMapId && ref.invoker.event === event.id)
            && this.referencesTarget(ref,map,event));
        const common = references.some(ref => ref.source.common && ref.invoker.map === sourceMapId
            && ref.invoker.event === event.id && this.referencesTarget(ref,map,event) && ref.value !== 0);
        const outbound = references.some(ref => ref.invoker.map === sourceMapId && ref.invoker.event === event.id
            && (ref.maps.includes('?') || ref.maps.includes(sourceMapId) && !own.has(ref.value)));
        if (inbound || outbound || common) {
            throw new Error('此事件与原地图中的事件或公共事件有本地引用，不能直接跨图移动。请返回原图粘贴或撤销剪切，再明确调整这些引用。');
        }
    }

    static identityExists(projectPath, map, identity) {
        const fs = require('fs'), path = require('path');
        if ((map.events || []).some(event => event?.ironmoonId === identity)) return true;
        const projectId = this.authorFiles().read(fs, path.join(projectPath, 'ironmoon.project.json')).id;
        const infos = this.authorFiles().read(fs, path.join(projectPath, 'data', 'MapInfos.json'));
        for (const info of infos.filter(Boolean)) {
            if (info.id === map.id) continue;
            const other = this.authorFiles().read(fs, path.join(projectPath, 'data', `Map${String(info.id).padStart(3, '0')}.json`));
            if ((other.events || []).some(event => event
                && (event.ironmoonId || `reactor_${projectId}_${info.id}:event_${event.id}`) === identity)) return true;
        }
        return false;
    }

    static ensureIdentities(map) {
        const owners = new Set();
        for (const event of (map.events || []).filter(Boolean)) {
            if (!event.ironmoonId || owners.has(event.ironmoonId)) {
                throw new Error('Missing or duplicate event identity. Save cancelled; the event was not renumbered.');
            }
            owners.add(event.ironmoonId);
            const pages = new Set();
            for (const page of event.pages || []) {
                if (!page.ironmoonId || pages.has(page.ironmoonId)) {
                    throw new Error('Missing or duplicate event page identity. Save cancelled.');
                }
                pages.add(page.ironmoonId);
            }
        }
    }

    static launch(manager, projectPath, sourceMap, ui, dependencies = {}) {
        const fs = dependencies.fs || require('fs');
        const path = dependencies.path || require('path');
        const spawn = dependencies.spawn || require('child_process').spawn;
        const tell = message => ui?.showMapNote?.(message);
        const fail = message => {
            manager.lastLaunchError = String(message);
            tell('Defold playtest failed. See the diagnostic log.');
            if (typeof RRDialog !== 'undefined') {
                RRDialog.alert(String(message), { title: 'Defold Playtest', kind: 'error' });
            }
        };
        try {
            if (manager.playtestProcess) throw new Error('Close the running playtest before starting another.');
            const config = this.readConfig(projectPath, fs, path);
            const referenceMarker = path.join(config.defoldRoot, 'REFERENCE_RUNTIME');
            if (fs.existsSync(referenceMarker) && fs.readFileSync(referenceMarker, 'utf8')
                .startsWith('This directory is a standalone author contract')) {
                throw new Error('参考运行时提供作者校验和 Lua 事件示例。图形试玩请在“游戏连接”中选择完整游戏；命令行示例：npm run example --prefix editor。');
            }
            const map = Number(sourceMap);
            if (!Number.isInteger(map) || map < 1 || map > 999999) throw new Error('Select an authored map before playtesting.');
            const scenario=manager.authorScenario;manager.authorScenario=null;
            if(scenario&&!/^[A-Za-z0-9_-]{1,48}$/.test(scenario))throw new Error('Invalid author scenario ID.');
            const eventTest=manager.authorEventTest;manager.authorEventTest=null;
            if(eventTest&&!/^[A-Za-z0-9_-]{1,48}$/.test(eventTest))throw new Error('Invalid event test ID.');
            const child = spawn('pwsh.exe', ['-NoProfile', '-File', config.runner,
                '-Project', path.resolve(projectPath), '-SourceMap', String(map), '-Namespace', config.qaNamespace,
                ...(scenario?['-Scenario',scenario]:[]),...(eventTest?['-EventTest',eventTest]:[])],
                { cwd: config.defoldRoot, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            manager.playtestProcess = child;
            const preview = manager.lastPreview = { projectPath: path.resolve(projectPath), sourceMap: map,
                id:require('crypto').randomUUID(),startedAt:new Date().toISOString(),
                scenario: scenario || null,eventTest:eventTest||null, state: 'building' };
            const record=()=>{
                if(typeof IronmoonPreviewHistory==='undefined')return;
                try{IronmoonPreviewHistory.remember(preview);}
                catch(error){tell('试玩历史未能保存：'+error.message);}
            };
            if(typeof IronmoonPreviewHistory!=='undefined'){
                try{
                    preview.sources=IronmoonPreviewHistory.sources(projectPath);
                    const preset=this.authorFiles().read(fs,path.join(projectPath,'data/System.json')).ironmoonScenarios?.find(p=>p.id===scenario);
                    if(preset){preview.scenarioName=preset.name;preview.steps=preset.steps||'';}
                }catch(error){tell('未能记录全部试玩来源：'+error.message);}
            }
            record();
            manager.lastLaunchError = null;
            let diagnostic = '', pendingLine = '';
            const append = chunk => {
                const text = String(chunk);
                diagnostic = (diagnostic + text).slice(-12000);
                pendingLine += text;
                const lines = pendingLine.split(/\r?\n/);
                pendingLine = lines.pop();
                for (const line of lines) {
                    if(line.startsWith('REACTOR_INSPECTION ')) {
                        try{const record=JSON.parse(line.slice('REACTOR_INSPECTION '.length));if(typeof record.inspection==='string')preview.inspection=record.inspection;}catch(_){}
                    }
                    if (line.startsWith('REACTOR MAP ')) tell(line);
                    if (line.startsWith('REACTOR_PREVIEW ')) {
                        try {
                            const report = JSON.parse(line.slice('REACTOR_PREVIEW '.length));
                            if (typeof report.map === 'string' && /^[a-f0-9]{64}$/.test(report.workspace)
                                && /^[a-f0-9]{64}$/.test(report.author)) Object.assign(preview, report);
                        } catch (_) { /* A malformed log line cannot change the preview identity. */ }
                    }
                    if (line.startsWith('QA engine=')) preview.state = 'running';
                    if(line.startsWith('REACTOR_INSPECTION ')||line.startsWith('REACTOR_PREVIEW ')||line.startsWith('QA engine='))record();
                }
            };
            child.stdout?.on('data', append);
            child.stderr?.on('data', append);
            child.on('error', error => {
                if (manager.playtestProcess === child) manager.playtestProcess = null;
                preview.state = 'failed';
                preview.diagnostic=error.message;record();
                fail(error.message);
            });
            child.on('close', code => {
                if (manager.playtestProcess === child) manager.playtestProcess = null;
                preview.state = code === 0 ? 'closed' : 'failed';
                preview.diagnostic=diagnostic;record();
                if (code === 0) tell('Local Defold playtest closed. Shipped exports and the default entry are unchanged.');
                else fail(diagnostic.slice(-3000) || `Defold runner exited with code ${code}.`);
            });
            // The one child belongs to this preview. Closing it also ends its native game.
            if ((dependencies.platform || process.platform) === 'win32' && child.pid) {
                child.kill = () => {
                    spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'],
                        { shell: false, windowsHide: true, stdio: 'ignore' });
                    return true;
                };
            }
            const hint = typeof window !== 'undefined' && window.I18n
                ? window.I18n.t('ironmoon.playtestHint')
                : 'Previewing an isolated copy of the current game workspace; shipped exports and the default entry are unchanged.';
            tell(`Local Defold playtest: building map #${map}. ${hint}`);
            return true;
        } catch (error) {
            fail(error.message);
            return false;
        }
    }
}

if (typeof window !== 'undefined') window.IronmoonDefoldBridge = IronmoonDefoldBridge;
if (typeof module !== 'undefined' && module.exports) module.exports = IronmoonDefoldBridge;

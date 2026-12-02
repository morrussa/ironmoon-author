// Author-only bookmarks use ordinary comment rows so groups travel with the commands they enclose.
class IronmoonEventGroups {
    static marker(row) {
        if (row?.code !== 108 || row.parameters?.length !== 1 || typeof row.parameters[0] !== 'string') return null;
        return ['start', 'end'].includes(row.ironmoonGroup) ? row.ironmoonGroup : null;
    }

    static collect(list, siblings) {
        const root = [], stack = [];
        let target = root;
        for (const node of siblings) {
            const kind = node.start === node.end && this.marker(list[node.start]);
            if (kind === 'start') {
                stack.push({ opener: node, parent: target });
                target = [];
            } else if (kind === 'end' && stack.length) {
                const children = target;
                const { opener, parent } = stack.pop();
                target = parent;
                target.push({ kind: 'group', start: opener.start, end: node.end, children });
            } else {
                target.push(node);
            }
        }
        // A partial/pasted marker never hides the rest of a page.
        while (stack.length) {
            const { opener, parent } = stack.pop();
            parent.push(opener);
            for (const child of target) parent.push(child);
            target = parent;
        }
        return root;
    }

    static walk(nodes, visit) {
        for (const node of nodes) {
            if (visit(node)) return node;
            for (const children of node.children ? [node.children] : (node.arms || []).map(arm => arm.children)) {
                const match = this.walk(children, visit);
                if (match) return match;
            }
        }
        return null;
    }

    static insertEmpty(list, index, indent, name) {
        const mark = (kind, value) => ({ code: 108, indent, parameters: [value], ironmoonGroup: kind });
        list.splice(index, 0, mark('start', name), mark('end', ''));
    }

    static target(list, index) {
        if (this.marker(list[index]) !== 'start') return null;
        const blocks = typeof IronmoonEventBlocks !== 'undefined' ? IronmoonEventBlocks : require('./EventBlocks.js');
        const node = this.walk(blocks.nodes(list), item => item.start === index && item.kind === 'group');
        return node && {index:node.end, indent:list[index].indent || 0};
    }

    static async rename(container, page, index, refresh) {
        const row = page.list[index];
        if (this.marker(row) !== 'start') return;
        const dialog = container.ownerDocument.defaultView.RRDialog || RRDialog;
        const name = await dialog.prompt('组名', {
            title:'修改组名', value:row.parameters[0], validate:value=>value.trim()?'':'请输入组名。'
        });
        if (name && container.isConnected && page.list[index] === row) {
            row.parameters[0] = name.trim();
            refresh();
        }
    }

    static async create(container, page, index, indent, adapter) {
        const before = JSON.stringify(page.list);
        const dialog = container.ownerDocument.defaultView.RRDialog || RRDialog;
        const name = await dialog.prompt('组名', {
            title: '新建空组', validate: value => value.trim() ? '' : '请输入组名。'
        });
        if (!name || !container.isConnected || before !== JSON.stringify(page.list)) return;
        this.insertEmpty(page.list, index, indent, name.trim());
        adapter.select(index + 1, {});
        adapter.refresh();
        const destination=adapter.root?.() || container;
        const slot=destination.querySelector(`.event-group-drop[data-index="${index+1}"]`);
        slot?.focus({preventScroll:true});
        slot?.scrollIntoView({block:'nearest'});
    }
}
if (typeof module !== 'undefined') module.exports = IronmoonEventGroups;

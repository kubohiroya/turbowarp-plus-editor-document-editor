// SPDX-License-Identifier: MPL-2.0
import type {HostObject, HostWindow, ScratchHost} from './types.ts';
// A separate read-only ScratchBlocks workspace; it never registers an extension with the VM.
import {embeddedYamlRootHatShapeExtension, registerEmbeddedYamlRootHatShape, type EmbeddedYamlRootShapeHost} from '@kubohiroya/turbowarp-document-data/document-source';
let serial = 0;
const record = (value: unknown): value is HostObject => value !== null && typeof value === 'object' && !Array.isArray(value);
const valueOf = (field: unknown) => Array.isArray(field) ? field[0] : record(field) ? field.value : field;
function fail(message: string): never { throw new Error(message); }

function menuOptions(menu: unknown) {
    const items = Array.isArray(menu) ? menu : record(menu) ? menu.items : undefined;
    if (!Array.isArray(items) || !items.length) fail('Preview menus require static items.');
    return items.map((item: unknown) => typeof item === 'string' ? [item, item] :
        record(item) && typeof item.text === 'string' && typeof item.value === 'string' ? [item.text, item.value] :
            fail('The preview menu has an unsupported item.'));
}

/** Convert declarative extension information only; no owner JavaScript is evaluated. */
export function compilePreviewDefinition(definition: unknown, alias: string, menus: Record<string, HostObject> = {}) {
    if (!record(definition) || typeof definition.text !== 'string' && !Array.isArray(definition.text)) fail('A preview block declaration is required.');
    const lines: unknown[] = Array.isArray(definition.text) ? definition.text : [definition.text];
    const json: HostObject = {type: alias, inputsInline: true, category: 'extension',
        colour: definition.color1 || definition.colour || '#5f68a8',
        colourSecondary: definition.color2 || '#505a94', colourTertiary: definition.color3 || '#404b7d'};
    let row = 0, branches = 0;
    for (const [lineIndex, line] of lines.entries()) {
        if (typeof line !== 'string') fail('Preview block labels must be strings.');
        const args: HostObject[] = [];
        let message = line.replace(/\[([A-Za-z][A-Za-z0-9_]*)\]/gu, (_, name) => {
            const argument = definition.arguments?.[name];
            if (!record(argument)) fail(`The preview declaration is missing argument ${name}.`);
            if (String(argument.type).toLowerCase() === 'image') {
                args.push({type: 'field_image', src: argument.dataURI, width: 20, height: 20, alt: ''});
            } else if (argument.menu && menus[argument.menu]?.acceptReporters !== true) {
                args.push({type: 'field_dropdown', name, options: menuOptions(menus[argument.menu])});
            } else {
                args.push({type: 'input_value', name});
            }
            return `%${args.length}`;
        });
        if (lineIndex === 0 && typeof definition.blockIconURI === 'string') {
            message = message.replace(/%(\d+)/gu, (_, number) => `%${Number(number) + 1}`);
            args.unshift({type: 'field_image', src: definition.blockIconURI, width: 24, height: 24, alt: ''});
            message = `%1 ${message}`;
        }
        json[`message${row}`] = message;
        json[`args${row++}`] = args;
        if (branches < (definition.branchCount || 0)) {
            branches++;
            json[`message${row}`] = '%1';
            json[`args${row++}`] = [{type: 'input_statement', name: branches === 1 ? 'SUBSTACK' : `SUBSTACK${branches}`}];
        }
    }
    while (branches < (definition.branchCount || 0)) {
        if (branches >= 4) fail('The preview block has too many branches.');
        branches++;
        json[`message${row}`] = '%1';
        json[`args${row++}`] = [{type: 'input_statement', name: branches === 1 ? 'SUBSTACK' : `SUBSTACK${branches}`}];
    }
    const kind = String(definition.blockType || 'command').toLowerCase();
    json.extensions = [kind === 'hat' || kind === 'event' ? 'shape_hat' :
        kind === 'reporter' ? 'output_string' : kind === 'boolean' ? 'output_boolean' :
            definition.isTerminal ? 'shape_end' : 'shape_statement', 'scratch_extension'];
    if ((kind === 'hat' || kind === 'event') && definition.extensions?.includes(embeddedYamlRootHatShapeExtension)) {
        json.extensions.push(embeddedYamlRootHatShapeExtension);
    }
    return json;
}

/** Disposes a workspace that is out of the document, a few blocks at a time while the Editor is idle. */
function disposeLater(B: HostObject, workspace: HostObject, win: Window, restoreMain: () => void) {
    // A drawn block draws its parent again when it is taken out, and the workspace measures itself.
    workspace.setResizesEnabled?.(false);
    for (const block of workspace.getAllBlocks()) block.rendered = false;
    const later = () => {
        if (win.requestIdleCallback) win.requestIdleCallback(step, {timeout: 1000});
        else win.setTimeout(step, 30);
    };
    const step = () => {
        const until = win.performance.now() + 8;
        B.Events.disable();
        try {
            let tops: HostObject[];
            while ((tops = workspace.getTopBlocks(false)).length) {
                for (const block of tops) {
                    // From the top down, so that no block has to look up its place through others.
                    for (const child of [...block.getChildren(false)]) child.unplug();
                    block.dispose(false);
                    if (win.performance.now() > until) { later(); return; }
                }
            }
            // This also closes the menu or the text field that is open in the Editor.
            if (B.WidgetDiv?.isVisible?.() || B.DropDownDiv?.isVisible?.()) { win.setTimeout(later, 500); return; }
            workspace.dispose();
        } finally {
            restoreMain();
            B.Events.enable();
        }
    };
    later();
}

/** Render a provider's plain block graph without changing the live workspace or VM. */
export async function renderBlockPreview({container, model, getScratch, vm, signal}: {container: HTMLElement; model: HostObject; getScratch?: () => ScratchHost | undefined; vm: HostObject; signal?: AbortSignal}) {
    if (!container?.ownerDocument || !record(model?.blocks) || !Array.isArray(model.rootIds) || !model.rootIds.length) fail('The owner did not provide a block preview graph.');
    const cancelled = () => {
        if (signal?.aborted) {
            const error = new Error('The obsolete block preview was cancelled.');
            error.name = 'AbortError';
            throw error;
        }
    };
    cancelled();
    const entries = Object.entries(model.blocks);
    if (entries.length > 4000 || model.rootIds.length > 128) fail('The document is too large for a block preview.');
    const Scratch = await (typeof getScratch === 'function' ? getScratch() : (container.ownerDocument.defaultView as HostWindow).Scratch);
    cancelled();
    if (typeof Scratch?.gui?.getBlockly !== 'function') fail('The Editor does not provide ScratchBlocks.');
    const B = await Scratch.gui.getBlockly();
    cancelled();
    registerEmbeddedYamlRootHatShape(B as EmbeddedYamlRootShapeHost);
    const main = B.getMainWorkspace();
    if (!main) fail('The Editor workspace is unavailable.');
    const doc = container.ownerDocument, win = doc.defaultView!;
    const number = ++serial, prefix = `twpe_preview_${number}_`;
    const surface = doc.createElement('div');
    surface.className = 'twpe-yaml-block-surface';
    // Keep layout measurable without painting intermediate, disconnected blocks between chunks. It is not inherited:
    // revealing the surface does not style thousands of blocks a second time, as `visibility` would.
    surface.style.cssText = 'position:relative;width:100%;height:100%;min-width:180px;background:white;opacity:0;contain:strict;';
    surface.dataset.twpeBlockPreview = String(number);
    const summary = doc.createElement('pre');
    summary.className = 'twpe-yaml-preview-accessible';
    summary.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:pre;';
    summary.id = `${prefix}source`;
    summary.textContent = typeof model.source === 'string' ? model.source : '';
    surface.setAttribute('aria-describedby', summary.id);
    container.replaceChildren(surface, summary);
    const aliases = new Map<string, string>(), registered: string[] = [], made: Array<[string, HostObject, HostObject]> = [], visited = new Set<string>(), visiting = new Set<string>();
    const declarations = new Map<string, HostObject>((model.blockDefinitions || []).map((item: HostObject) => [item.opcode, item]));
    let workspace: HostObject | undefined, observer: ResizeObserver | undefined, disposed = false;
    const restoreMain = () => {const active = B.getMainWorkspace();if (!active || active === workspace) B.mainWorkspace = main;};
    const cleanup = () => {
        if (disposed) return;
        disposed = true;
        observer?.disconnect();
        surface.remove(); summary.remove();
        for (const alias of registered) delete B.Blocks[alias];
        restoreMain();
        // Thousands of blocks take long to dispose, and nobody sees them any more. Do not keep the Editor waiting for it.
        if (workspace) disposeLater(B, workspace, win, restoreMain);
    };
    // Every yield lets the browser draw a frame of the whole Editor, so yield by elapsed time, not by block.
    let resumed = win.performance.now();
    const yieldToEditor = async () => {
        if (win.performance.now() - resumed < 40) return;
        B.Events.enable();
        try {
            restoreMain();
            // The frame need not lay out the blocks. Only the frame: Chrome 159 crashes when Scratch Blocks measures a
            // text in a long script hidden this way.
            surface.style.setProperty('content-visibility', 'hidden');
            await new Promise<void>(resolve => win.setTimeout(resolve, 0));
            cancelled();
        } finally { surface.style.removeProperty('content-visibility'); B.Events.disable(); resumed = win.performance.now(); }
    };
    B.Events.disable();
    try {
        cancelled();
        // inject normally changes Blockly.mainWorkspace; the Editor keeps ownership throughout.
        workspace = B.inject(surface, {readOnly: true, scrollbars: true, sounds: false, trashcan: false,
            // The Editor's own workspace colours carry its theme, so the preview follows it too.
            media: main.options?.pathToMedia, RTL: Boolean(main.RTL), colours: main.options?.colours,
            zoom: {controls: true, wheel: true, startScale: 0.85, minScale: 0.25, maxScale: 1.5}});
        restoreMain();
        surface.dataset.workspaceId = workspace!.id;
        workspace!.markFocused = restoreMain;
        for (const [id, data] of entries) {
            await yieldToEditor();
            if (!record(data) || typeof data.opcode !== 'string') fail(`Invalid preview block ${id}.`);
            let type = data.opcode;
            if (declarations.has(type) || !B.Blocks[type]) {
                if (!aliases.has(type)) {
                    const declaration = declarations.get(type);
                    if (!declaration) fail(`No declaration is available to preview ${type}.`);
                    const alias = `${prefix}definition_${aliases.size}`;
                    const json = compilePreviewDefinition(declaration, alias, model.menus || {});
                    B.defineBlocksWithJsonArray([json]);
                    registered.push(alias); aliases.set(type, alias);
                }
                type = aliases.get(type)!;
            }
            const block = workspace!.newBlock(type, `${prefix}${id}`);
            block.setDeletable(false); block.setMovable(false); block.setEditable(false);
            block.data = data.opcode;
            made.push([id, block, data]);
        }
        const byId = new Map(made.map(([id, block]) => [id, block]));
        function setFields(block: HostObject, fields: HostObject) {
            for (const [name, data] of Object.entries(fields || {})) {
                const field = block.getField(name);
                if (!field) fail(`The preview block has no field ${name}.`);
                const value = String(valueOf(data) ?? '');
                block.setFieldValue(value, name);
                if (String(field.getValue()) !== value && !(name === 'NUM' && Number(field.getValue()) === Number(value))) fail(`The preview cannot preserve field ${name}.`);
            }
        }
        function mutationNode(value: unknown): Element {
            if (!record(value)) fail('Invalid preview mutation.');
            const tag = value.tagName || 'mutation';
            if (!/^[A-Za-z][A-Za-z0-9_-]*$/u.test(tag)) fail('Invalid preview mutation name.');
            const node = doc.createElement(tag);
            for (const [name, attribute] of Object.entries(value)) {
                if (name === 'tagName' || name === 'children') continue;
                if (!/^[A-Za-z][A-Za-z0-9_-]*$/u.test(name) || !['string','number','boolean'].includes(typeof attribute)) fail('Invalid preview mutation attribute.');
                node.setAttribute(name, String(attribute));
            }
            for (const child of value.children || []) node.appendChild(mutationNode(child));
            return node;
        }
        for (const [, block, data] of made) {
            await yieldToEditor();
            if (data.mutation && typeof block.domToMutation === 'function') block.domToMutation(mutationNode(data.mutation));
            setFields(block, data.fields);
            if (data.shadow) block.setShadow(true);
        }
        function literal(value: unknown) {
            if (!Array.isArray(value)) fail('Invalid preview literal.');
            const type = value[0];
            const numeric = [4, 5, 6, 7, 8].includes(type);
            if (!numeric && type !== 10 && type !== 9) fail('The preview contains an unsupported literal.');
            const block = workspace!.newBlock(numeric ? 'math_number' : type === 9 ? 'colour_picker' : 'text');
            block.setFieldValue(String(value[1] ?? ''), numeric ? 'NUM' : type === 9 ? 'COLOUR' : 'TEXT');
            block.setShadow(true); block.setEditable(false); block.setMovable(false); block.setDeletable(false);
            return block;
        }
        function edge(input: unknown) {
            const value = Array.isArray(input) ? input[1] ?? input[2] : record(input) ? input.block || input.shadow : null;
            if (value === null || value === undefined) return null;
            if (typeof value === 'string') return value;
            if (Array.isArray(value)) return value;
            fail('Invalid preview input connection.');
        }
        async function connect(id: string) {
            await yieldToEditor();
            if (visiting.has(id) || visited.has(id)) fail('The preview graph is cyclic or shared.');
            const data = model.blocks[id], block = byId.get(id);
            if (!block || !record(data)) fail('A referenced preview block is missing.');
            visiting.add(id);
            for (const [name, input] of Object.entries(data.inputs || {})) {
                const target = edge(input);
                if (target === null) continue;
                const slot = block.getInput(name);
                if (!slot?.connection) fail(`The preview block has no input ${name}.`);
                const child = typeof target === 'string' ? await connect(target) : literal(target);
                const connection = slot.type === B.NEXT_STATEMENT ? child.previousConnection : child.outputConnection;
                if (!connection) fail(`The preview cannot connect input ${name}.`);
                slot.connection.connect(connection);
            }
            if (typeof data.next === 'string') {
                const next = await connect(data.next);
                if (!block.nextConnection || !next.previousConnection) fail('Invalid preview statement connection.');
                block.nextConnection.connect(next.previousConnection);
            }
            visiting.delete(id); visited.add(id);
            return block;
        }
        // Connect every block before drawing any, as ScratchBlocks does when it loads a project. Connecting drawn blocks
        // registers the position of every connection below them again, which grows with the square of their number.
        // Nothing can be dragged or connected here, so the connections stay hidden and are never registered.
        async function draw(root: HostObject) {
            root.setConnectionsHidden?.(true);
            const blocks: HostObject[] = root.getDescendants(false).reverse();
            for (const block of blocks) {
                await yieldToEditor();
                block.initSvg();
            }
            // Rendering a block also looks up its place through all blocks above it and moves all blocks below it,
            // which again grows with the square of their number. Each block is placed once below instead.
            for (const block of blocks) {
                await yieldToEditor();
                block.renderMoveConnections_ = () => {};
                block.render(false);
            }
            for (const block of blocks) {
                delete block.renderMoveConnections_;
                const held = block.outputConnection || block.previousConnection, holder = held?.targetConnection;
                if (!holder) continue;
                const x = holder.offsetInBlock_.x - held.offsetInBlock_.x, y = holder.offsetInBlock_.y - held.offsetInBlock_.y;
                if (x || y) block.getSvgRoot().setAttribute('transform', `translate(${x},${y})`);
            }
        }
        const roots: HostObject[] = [];
        for (const id of model.rootIds) roots.push(await connect(id));
        for (const [id, block, data] of made) if (!visited.has(id)) {if (!data.shadow) fail('The preview contains unreachable blocks.');block.dispose(false);}
        let y = 28;
        for (const block of roots) {
            await draw(block);
            const xy = block.getRelativeToSurfaceXY();
            block.moveBy(28 - xy.x, y - xy.y);
            y += block.getHeightWidth().height + 40;
        }
        B.svgResize(workspace);
        const bounds = workspace!.getBlocksBoundingBox();
        const width = surface.clientWidth || 800;
        workspace!.setScale(Math.max(0.4, Math.min(1, (width - 64) / Math.max(1, bounds.width))));
        const metrics = workspace!.getMetrics();
        workspace!.scrollbar?.set(bounds.x * workspace!.scale - metrics.contentLeft - 24, bounds.y * workspace!.scale - metrics.contentTop - 24);
        restoreMain();
        cancelled();
        surface.style.removeProperty('contain');
        surface.style.removeProperty('opacity');
    } catch (cause) {
        cleanup();
        throw cause;
    } finally { restoreMain(); B.Events.enable(); }
    if (typeof win.ResizeObserver === 'function') {
        observer = new win.ResizeObserver(() => {if (!disposed) {B.svgResize(workspace); restoreMain();}});
        observer.observe(surface);
    }
    return Object.freeze({dispose: cleanup});
}

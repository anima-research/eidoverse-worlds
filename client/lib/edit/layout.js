import { boxesWanted, setBoxesShown } from './view-prefs.js';
import { worldEdgeWanted, setWorldEdgeShown } from '../edge.js';
import { editGridWanted, setEditGridShown } from './edit-grid.js';
import { register } from '../ui/actions.js';
import { bus } from '../base.js';
import * as Win from '../ui/windows.js';
const { getFrame, allFrames } = Win;
import { MIRROR_SIZE } from '../../../shared/edit-schema.js';
import { setTool, getTool, undo, redo, deselectAll, setBuildMode, setReadOnlyMode, workspaceMode, editSurface, removeKeyTargets, SPACES, getSpace, setSpace, getOwnOrigins, setOwnOrigins, createAtLook, createPictureAtLook, createDecalAtLook, createSoundAtLook, placeBlueprintAtLook } from './build.js';
import { chooseModels } from './upload.js';
import { armSocketPlacement } from './socket-edit.js';
import { COMPONENTS } from '../../../shared/protocol/component-spec.js';
import { LIGHT_DEFAULTS } from '../../../shared/components.js';
import { MESH_DEFAULT } from '../mesh-defaults.js';
import { GI_PLACE } from '../render/gi-outline.js';
import { ESSENTIAL_NAMES, ESSENTIALS } from '../../../shared/particle-effects.js';
import { THREE, scene } from '../core.js';
import { svg as iconSvg } from '../ui/icons.js';
import { withKeys, KEYHINTS } from './key-hints.js';
import * as Edits from './writes.js';
import { hasLevel } from '../../../shared/protocol/perceive.js';
import { structureTools, currentTool as structureTool } from './structure-ui.js';
import { TABS, openingTab, useTab } from './tabs.js';
import { placeStatusChips } from '../ui/status-chips.js';
import { replica } from '../net.js';
import { setFreeCam, freeCamState } from '../player/controller.js';
import { selection, openWorldCard, createSky } from './panels.js';
import { flashHint } from '../ui/ui.js';
import { LAYERS, LAYER_HINT } from '../../../shared/layers.js';
import { layerOn, setLayerOn } from './select-mask.js';
import { isolating, setIsolate } from './my-view.js';
import { skyExtrasAvailable } from '../sky/sky.js';

const LS = 'ew-edit-layout';
const DEF = { leftW: 300, rightW: 320, leftSplit: 0.55, leftTab: 'build', rightTab: 'inspector' };
let L = { ...DEF };
try { const stored = JSON.parse(localStorage.getItem(LS) || 'null'); L = { ...DEF, ...(stored ?? {}), leftTab: openingTab(stored) }; } catch { }
const save = () => { try { localStorage.setItem(LS, JSON.stringify(L)); } catch { } };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const TOOLS = [
  { id: 'select', icon: 'mousePointer2', key: 'Q', title: 'select (Q) — click a thing to select all of it, and click it again to select the part under the pointer. Dragging never moves anything' },
  { id: 'move', icon: 'move', key: 'G', title: 'move (G) — drag moves; Shift+drag raises · G again or right-click: world / object axes' },
  { id: 'rotate', icon: 'rotateCw', key: 'E', title: 'rotate (E) — drag turns about up · E again or right-click: world / object axes' },
  { id: 'scale', icon: 'scale3d', key: 'R', title: 'scale (R) — drag sizes; the handles stretch one axis · right-click: individual origins' },
  { id: 'pivot', icon: 'locateFixed', key: 'P', title: 'origin (P) — a thing turns and scales about its origin. Drag the handle to put the origin somewhere else; the handle snaps to the model\'s centre, base, corners and faces. What it draws stays where it is' },
];

const RTABS = [['inspector', 'Inspector'], ['attributes', 'Attributes'], ['history', 'History']];
let els = null;
let prevChat = null;
let prevWorld = null;
let on = false;

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function build() {
  if (els) return els;
  const top = el('div', 'edit-strip edit-top');
  const tools = el('div', 'edit-strip edit-tools');
  const left = el('div', 'edit-col edit-left');
  const right = el('div', 'edit-col edit-right');
  const lsplit = el('div', 'edit-split edit-split-v');
  const rsplit = el('div', 'edit-split edit-split-v');
  const split = el('div', 'edit-split edit-split-h');
  left.append(split);
  const tabs = el('div', 'edit-tabs');
  for (const [id, label] of TABS) {
    const b = el('button', 'edit-tab', label);
    b.dataset.tab = id;
    b.onclick = () => { L = useTab(L, id); save(); apply(); };
    tabs.append(b);
  }
  const rtabs = el('div', 'edit-tabs edit-rtabs');
  for (const [id, label] of RTABS) {
    const b = el('button', 'edit-tab', label);
    b.dataset.tab = id;
    b.onclick = () => { L = { ...L, rightTab: id }; save(); apply(); };
    rtabs.append(b);
  }
  bus.on('edit-righttab', (id) => { if (RTABS.some(([t]) => t === id)) { L = { ...L, rightTab: id }; save(); apply(); } });
  const strip = el('div', 'edit-toolstrip');
  for (const e of [top, tools, left, right, lsplit, rsplit, strip]) { e.hidden = true; document.body.append(e); }
  bus.on('structure-tool', paintStrip);

  for (const t of TOOLS) {
    const b = el('button', 'edit-tool');
    b.innerHTML = iconSvg(t.icon, 21);
    if (t.key) b.append(el('kbd', 'edit-tool-key', t.key));
    b.dataset.tool = t.id; b.disabled = !!t.disabled;
    b.title = withKeys(withKeys(t.title, { select: 'selectExtend', move: 'gizmo', rotate: 'gizmo', scale: 'gizmo', pivot: 'gizmo' }[t.id]), 'toolKeys');
    b.title = withKeys(b.title, { select: 'editCamera', move: 'resetTransform', rotate: 'resetTransform', scale: 'resetTransform', pivot: 'resetTransform' }[t.id]);
    b.onclick = () => setTool(t.id);
    if (SPACES[t.id]) b.oncontextmenu = (e) => {
      e.preventDefault(); closeMenus();
      const pop = el('div', 'edit-menu-pop edit-space-pop');
      if (SPACES[t.id].length > 1) for (const sp of SPACES[t.id]) {
        const row = el('button', 'edit-menu-item');
        row.append(el('span', '', `${getSpace(t.id) === sp ? '● ' : '○ '}${sp} axes`));
        row.onclick = () => { pop.remove(); setSpace(t.id, sp); setTool(t.id); };
        pop.append(row);
      }
      if (t.id !== 'move') {
        const row = el('button', 'edit-menu-item');
        if (t.id === 'rotate') row.style.borderTop = '1px solid rgba(255,255,255,0.15)';
        const label = el('span', ''); label.innerHTML = `${iconSvg(getOwnOrigins() ? 'check' : 'square', 12)} individual origins`; row.append(label);
        const objectAxes = t.id === 'rotate' && getSpace('rotate') === 'object';
        row.disabled = objectAxes; if (objectAxes) row.style.opacity = '0.5';
        row.title = objectAxes
          ? 'This option only works in world axes. In object axes, each thing already turns around its own pivot.'
          : t.id === 'scale' ? 'With several things selected, each grows in place, about its own pivot, instead of all together about their shared centre. Rotate has the same setting.'
          : 'With several things selected, a turn in world axes turns each about its own pivot instead of turning them together about their shared centre. Scale has the same setting.';
        row.onclick = () => { pop.remove(); setOwnOrigins(!getOwnOrigins()); setTool(t.id); };
        pop.append(row);
      }
      const r = b.getBoundingClientRect();
      Object.assign(pop.style, { position: 'fixed', left: `${r.right + 4}px`, top: `${r.top}px`, zIndex: 40 });
      document.body.append(pop);
    };
    tools.append(b);
  }
  bus.on('tool', paintTools);

  const menus = el('div', 'edit-menus');
  const mayWrite = () => workspaceMode() === 'edit' && Edits.hasBuildRights();
  const canEditSel = () => { if (!mayWrite()) return false; const sel = selection(); return sel.length > 0 && sel.every((id) => hasLevel(Edits.clientLevelFor(id), 'edit')); };
  const editMenu = menu('Edit', () => {
    const inSee = workspaceMode() === 'see';
    const leaveItem = { label: inSee ? 'leave inspector\tB' : 'leave builder mode\tB', run: () => (inSee ? setReadOnlyMode(false) : setBuildMode(false)) };
    // Hide write controls in the inspector (for everyone) and whenever the viewer lacks effective build rights.
    if (!mayWrite()) {
      return [
        { label: 'deselect\tEsc', run: deselectAll },
        leaveItem,
      ];
    }
    const sel = selection();
    const hasSel = sel.length > 0;
    const editSel = canEditSel();
    const noEdit = hasSel && !editSel;
    const needSelHint = () => flashHint('select something first', 3000, 'attn');
    return [
      { label: 'undo\tCtrl+Z', run: undo, title: KEYHINTS.undo.before },
      { label: 'redo\tCtrl+Shift+Z', run: redo, title: KEYHINTS.undo.before },
      { label: 'deselect\tEsc', run: deselectAll },
      { label: 'delete\tDel',
        run: editSel ? removeKeyTargets : noEdit ? Edits.warnNoBuildRights : needSelHint,
        title: editSel ? undefined : noEdit ? Edits.NO_BUILD_RIGHTS : 'select something first', limited: !editSel },
      { label: 'make reset button (the last one clicked resets the rest)', run: () => {
          if (noEdit) { Edits.warnNoBuildRights(); return; }
          if (sel.length < 2) return flashHint('select what it should send home, then Ctrl- or Shift-click the button last', 4200, 'attn');
          void Edits.makeResetButton(sel[0], sel.slice(1));
        },
        title: noEdit ? Edits.NO_BUILD_RIGHTS : 'The active thing, the last one you clicked, becomes a button. Using it (click, or E) puts every other selected thing back where it stands now.', limited: noEdit },
      { label: 'set home here', run: () => {
          if (noEdit) { Edits.warnNoBuildRights(); return; }
          if (!hasSel) return needSelHint();
          void Edits.setHomeHere(sel);
        },
        title: noEdit ? Edits.NO_BUILD_RIGHTS : 'Where a reset button sends the selected things back to: where they stand now.', limited: noEdit },
      leaveItem,
    ];
  });
  editMenu.dataset.menu = 'edit';
  const createMenu = menu('Create', () => {
      const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
      const shapes = (COMPONENTS.mesh?.enums?.shape ?? ['box', 'sphere', 'cylinder', 'plane', 'capsule']).map((k) => {
        const size = MESH_DEFAULT[k] ?? [1, 1, 1];
        return {
          label: cap(k),
          run: () => createAtLook({ mesh: { shape: k, size }, label: k }, { what: `create ${k}` }),
          title: `Create a ${k} primitive where the camera is looking`,
        };
      });
      const lightDefaultsFor = (kind) => (
        kind === 'spot' ? { ...LIGHT_DEFAULTS, kind: 'spot', angle: Math.PI / 4, inner: 0.2 }
          : kind === 'directional' ? { kind: 'directional', color: 0xfff5e4 }
            : { ...LIGHT_DEFAULTS, kind: 'point' }
      );
      const lights = (COMPONENTS.light?.enums?.kind ?? ['point', 'spot', 'directional']).map((kind) => ({
        label: kind === 'directional' ? 'Directional (sun)' : cap(kind),
        run: () => createAtLook({ light: lightDefaultsFor(kind), label: `${kind} light` }, { what: `create ${kind} light`, yOffset: 1.5 }),
        title: COMPONENTS.light?.docs?.kind ?? `Create a ${kind} light`,
      }));
      lights.push({
        label: 'GI volume',
        run: () => createAtLook({ zone: { shape: 'box', size: [...GI_PLACE.size] }, 'gi-volume': {}, label: GI_PLACE.label }, { what: 'create GI volume', yOffset: GI_PLACE.size[1] / 2 }),
        title: 'A box of baked bounce light for a room (Godot\'s VoxelGI, Unity\'s Adaptive Probe Volume): its lamps\' light off the walls, floor and furniture. It stands where the camera is looking; resize it with the scale tool. What moves is left out of the bake',
      });
      lights.push({
        label: 'Reflection probe',
        run: () => createAtLook({ zone: { shape: 'box', size: [...GI_PLACE.size] }, 'reflection-probe': {}, label: 'Reflection probe' }, { what: 'create reflection probe', yOffset: GI_PLACE.size[1] / 2 }),
        title: 'A box fitted to a room: inside it, metal and glass reflect the room instead of the sky (Godot\'s and Unity\'s Reflection Probe). It stands where the camera is looking; fit it to the walls with the scale tool and keep its middle clear',
      });
      const effects = ESSENTIAL_NAMES.map((name) => ({
        label: cap(name),
        run: () => createAtLook({ particles: { effect: name, playing: true }, label: name }, { what: `create ${name} effect`, yOffset: 0.5 }),
        title: `Create a ${ESSENTIALS[name]?.reads ?? name} particle emitter`,
      }));
      const sel = selection();
      const hasSel = sel.length > 0;
      const bps = Edits.blueprints();
      const bpItems = bps.length
        ? bps.map((b) => ({
            label: b.name || b.hash.slice(0, 14),
            run: () => placeBlueprintAtLook(b.hash, b.name || 'blueprint'),
            title: `${b.parts ?? '?'} part${b.parts === 1 ? '' : 's'} — place a copy where the camera is looking`,
          }))
        : [{ label: 'None yet', disabled: true, title: 'Select something and click Save as blueprint to publish one here' }];
      const hasExtras = skyExtrasAvailable();
      const envs = [['sky', 'Sky', 'skymesh'], ['sky', 'Eanpa sky', 'eidoverse'], ['terrain', 'Terrain'], ['grass', 'Grass'], ['environment', 'Ambient light and fog']].map(([k, lab, kind]) => ({
        label: lab,
        ...(kind === 'eidoverse' && !hasExtras ? { disabled: true } : {}),
        run: () => { L = useTab(L, 'build'); save(); apply(); if (kind) createSky(kind); else openWorldCard(k); },
        title: kind === 'skymesh' ? 'The default sky: clear, with a sun'
          : kind === 'eidoverse' ? (hasExtras ? 'Detailed sky: clouds, stars and weather, each on its card' : 'Detailed sky extras are not installed on this server')
          : `Open the world's ${lab.toLowerCase()} settings in the Inspector`,
      }));
      return [
        { label: 'Empty', run: () => createAtLook({ label: 'empty' }, { what: 'create empty' }), title: 'Create a bare entity for grouping or parenting' },
        { label: 'Shape', children: shapes, title: 'Parametric mesh primitives' },
        { label: 'Light', children: lights, title: 'Scene lights' },
        { label: 'Mirror', run: () => createAtLook({ mesh: { shape: 'plane', size: [...MIRROR_SIZE] }, mirror: {}, label: 'mirror' }, { what: 'create mirror', yOffset: MIRROR_SIZE[2] / 2, facing: true }),
          title: 'A mirror on the wall you are looking at, or standing on the ground facing you. Everyone sees themselves in it' },
        { label: 'Sound…', run: () => createSoundAtLook(), title: 'Upload an audio clip and place a spatial sound where the camera is looking' },
        { label: 'Picture…', run: () => createPictureAtLook(), title: 'Upload an image and place a picture quad where the camera is looking' },
        { label: 'Upload…', run: chooseModels, title: 'Upload a 3D model (.glb) and place it' },
        { label: 'or drag a file onto the page', disabled: true },
        { label: 'Decal…', run: () => createDecalAtLook(), title: 'Upload an image and lay it on the wall, floor or thing the camera is looking at' },
        { label: 'Effect', children: effects, title: 'Built-in particle presets' },
        hasSel
          ? { label: 'Seat / socket', run: () => armSocketPlacement(sel[0]), title: `Click a spot on ${sel[0]} to place a station socket` }
          : { label: 'Seat / socket', disabled: true, title: 'Select a thing first to place a station socket on it' },
        { label: 'Model…', run: () => { L = useTab(L, 'build'); save(); apply(); setTimeout(() => document.querySelector('[data-frame="build"] input[type="text"], [data-frame="build"] input')?.focus(), 50); },
          title: 'Open the Build library search to pick a 3D model' },
        { label: 'Blueprint', children: bpItems, title: 'Published blueprints in this world' },
        { label: 'Environment', children: envs, title: 'World sky, weather, terrain, and grass' },
      ];
    });
  createMenu.dataset.menu = 'create';
  const layoutMenu = menu('Layout', () => [
      { label: 'reset workspace layout', run: () => { L = { ...DEF }; save(); apply(); } },
      { label: `${getFrame('chat')?.visible ? 'hide' : 'show'} chat`, run: () => { getFrame('chat')?.toggle(); apply(); } },
      ...(mayWrite() ? [{ label: `${getFrame('console')?.visible ? 'hide' : 'show'} console (scripts)`, run: () => getFrame('console')?.toggle() }] : []),
    ]);
  const hudPanelsMenu = menu('HUD Panels', () => allFrames().filter((f) => !f.docked && !f.el.classList.contains('edit')).map((f) => ({
      label: `${f.visible ? '● ' : '○ '}${panelName(f.id)}`, run: () => { f.toggle(); if (f.visible) f.el.style.zIndex = '30'; },
    })));
  menus.append(editMenu, createMenu, layoutMenu, hudPanelsMenu);
  const undoBtn = el('button', 'edit-btn'); undoBtn.innerHTML = `${iconSvg('undo2', 14)}<span>undo</span>`; undoBtn.title = 'Ctrl+Z'; undoBtn.onclick = () => undo();
  const view = el('div', 'edit-viewbtns');
  const tick = (on) => (on ? '✓ ' : '   ');   // a plain check mark: ☑ draws as a colour emoji on some systems
  const vmenu = menu('Viewport', () => [
    { label: `${tick(isolating())}isolate selected`, title: 'show only what is selected (with what it rides and what rides it), in your view only', run: () => toggleIsolate() },
    { label: `${tick(shade === 'shaded')}shaded`, run: () => setShade('shaded') },
    { label: `${tick(shade === 'wire')}wireframe`, run: () => setShade('wire') },
    { label: `${tick(shade === 'flat')}flat shaded`, title: 'every face lit flat, in one grey: the forms without their textures', run: () => setShade('flat') },
    { label: `${tick(editGridWanted())}grid`, title: 'the builder\'s grid: faint metre squares on the ground\'s level, with the X axis red and the Z axis blue (in your view only, and only in builder mode)', run: () => setEditGridShown(!editGridWanted()) },
    { label: `${tick(boxesWanted())}bounding boxes`, title: 'a box round what is selected, and the space each decal paints into (in your view only)', run: () => setBoxesShown(!boxesWanted()) },
    { label: `${tick(worldEdgeWanted())}world edge`, title: 'draw the world\'s bounds as a fence (things are kept in either way)', run: () => setWorldEdgeShown(!worldEdgeWanted()) },
  ]);
  vmenu.dataset.menu = 'viewport';
  const smenu = menu('Select', () => LAYERS.map((ly) => ({ label: `${tick(layerOn(ly))}${ly}`, title: `${LAYER_HINT[ly]}: click to ${layerOn(ly) ? 'stop clicks landing on' : 'let clicks land on'} these (in your view only)`, run: () => setLayerOn(ly, !layerOn(ly)) })));
  smenu.dataset.menu = 'select';
  const wire = el('button', 'edit-vbtn'); wire.innerHTML = iconSvg('box', 16); wire.title = 'wireframe'; wire.dataset.view = 'wire';
  wire.onclick = () => { setShade(shade === 'wire' ? 'shaded' : 'wire'); };
  shadeBtn = wire;
  const full = el('button', 'edit-vbtn'); full.innerHTML = iconSvg('maximize', 16); full.title = KEYHINTS.fullscreen.before; full.dataset.view = 'full';
  full.onclick = toggleFullscreen;
  document.addEventListener('fullscreenchange', () => full.classList.toggle('on', !!document.fullscreenElement));
  const camSw = el('span', 'edit-camsw');
  for (const [k, label, title] of [['body', 'Body', 'the camera orbits your body; WASD walks'], ['free', 'Free', 'the camera is on its own: WASD flies it, your body waits where it stood. B steps back into your body and keeps this spot; Body resets it']]) {
    const b = el('button', 'edit-btn edit-cam', label); b.dataset.cam = k; b.title = title;
    b.onclick = () => { setFreeCam(k === 'free'); paintCam(); };
    camSw.append(b);
  }
  const paintCam = () => { for (const b of camSw.children) b.classList.toggle('on', (b.dataset.cam === 'free') === freeCamState().on); };
  bus.on('edit-freecam', paintCam); paintCam();
  const vbar = el('div', 'edit-viewbar'); vbar.hidden = true; document.body.append(vbar);
  vbar.append(vmenu, camSw, wire, smenu);
  view.append(full);
  const mode = el('span', 'build-mode-label');
  const roLeave = el('button', 'edit-btn edit-ro-leave', 'leave (B)');
  roLeave.title = 'leave inspector (B or Esc)';
  roLeave.onclick = () => setReadOnlyMode(false);
  roLeave.hidden = true;
  const roTabs = el('span', 'edit-ro-tabs');
  for (const [k, label] of [['hierarchy', 'Objects'], ['inspector', 'Details']]) {
    const b = el('button', 'edit-btn edit-ro-tab', label);
    b.dataset.roTab = k;
    b.onclick = () => { narrowTab = k; apply(); };
    roTabs.append(b);
  }
  roTabs.hidden = true;
  const seat = el('span', 'edit-seat');
  top.append(seat, menus, undoBtn, roTabs, roLeave, view, mode);
  bus.on('tool', () => { mode.textContent = getTool(); });
  mode.textContent = getTool();

  dragSplit(lsplit, (dx) => { L.leftW = clamp(L.leftW + dx, 200, innerWidth * 0.45); });
  dragSplit(rsplit, (dx) => { L.rightW = clamp(L.rightW - dx, 220, innerWidth * 0.45); });
  dragSplit(split, (_dx, dy) => { L.leftSplit = clamp(L.leftSplit + dy / left.clientHeight, 0.15, 0.85); });
  addEventListener('resize', () => { if (on) apply(); });

  els = { top, tools, left, right, split, lsplit, rsplit, tabs, rtabs, strip, vbar, menus, undoBtn, view, mode, roLeave, roTabs };
  paintTools();
  return els;
}

function fitSeat() {
  if (!els || !on) return;
  const seat = els.top.firstElementChild;
  const bar = els.top.getBoundingClientRect();
  let right = bar.left;
  for (const sel of ['#menu-button', '#micbtn', '#earbtn', '#xrbtn']) {
    const e = document.querySelector(sel);
    if (!e || getComputedStyle(e).display === 'none') continue;
    const r = e.getBoundingClientRect();
    if (r.width && r.bottom <= bar.bottom + 1 && r.top >= bar.top - 1) right = Math.max(right, r.right);
  }
  const padL = parseFloat(getComputedStyle(els.top).paddingLeft) || 0;
  const w = `${Math.max(0, Math.round(right - bar.left - padL + 6))}px`;
  if (seat.style.width !== w) seat.style.width = w;
}

function paintStrip() {
  if (!els) return;
  const t = structureTool();
  const info = t ? structureTools().find((x) => x.k === t) : null;
  els.strip.hidden = !(on && info);
  if (els.vbar.style.left) els.vbar.style.top = `${40 + 8 + (els.strip.hidden ? 0 : 30)}px`;
  if (!info) return;
  els.strip.innerHTML = '';
  const name = el('span', 'edit-toolstrip-name');
  name.innerHTML = iconSvg(info.icon, 14);
  name.append(el('span', '', info.label));
  els.strip.append(name, el('span', 'edit-toolstrip-hint', info.hint), el('span', 'edit-toolstrip-esc'));
  els.strip.lastChild.append(el('kbd', '', 'Esc'), document.createTextNode(' to drop'));
}

let shade = 'shaded', shadeBtn = null;
const shadeMats = {};
function setShade(v) {
  const was = shadeMats[shade];
  shade = ['wire', 'flat'].includes(v) ? v : 'shaded';
  if (shade === 'wire') shadeMats.wire ??= new THREE.MeshBasicNodeMaterial({ color: 0xbfc4cc, wireframe: true, toneMapped: false });
  if (shade === 'flat') shadeMats.flat ??= new THREE.MeshStandardNodeMaterial({ color: 0xb9bdc4, roughness: 0.85, metalness: 0, flatShading: true });
  if (shade !== 'shaded') scene.overrideMaterial = shadeMats[shade];
  else if (!scene.overrideMaterial || scene.overrideMaterial === was) scene.overrideMaterial = null;
  shadeBtn?.classList.toggle('on', shade === 'wire');
}
function toggleIsolate() {
  const all = Object.keys(replica.st?.entities ?? {}), parentOf = (id) => replica.st?.entities?.[id]?.c?.parent?.to ?? null;
  if (isolating()) { setIsolate(null, parentOf, all); flashHint('isolate off: everything is shown again', 2000); return; }
  const ids = selection();
  if (!ids.length) { flashHint('select something first, then Viewport ▸ isolate selected', 3000); return; }
  const n = setIsolate(ids, parentOf, all);
  flashHint(`isolated: ${n} thing${n === 1 ? '' : 's'} shown, in your view only — Viewport ▸ isolate selected again shows the rest`, 4000);
}

function toggleFullscreen() {
  if (document.fullscreenElement) { Win.noteOwnFullscreenExit?.(); Promise.resolve(document.exitFullscreen?.()).catch(() => {}); }
  else document.documentElement.requestFullscreen?.();
}
register({ id: 'view:fullscreen', title: 'full screen', key: 'F11', group: 'view',
  keywords: ['fullscreen', 'full screen', 'video', 'record', 'hide browser', 'kiosk'],
  detail: 'the whole screen, no browser chrome: F11 or the button toggles it; Esc leaves it', run: toggleFullscreen });
// F11 is taken here: the browser's own F11 full screen sets no fullscreenElement and Esc can't leave it; the page's is
// the Fullscreen API's, which Esc leaves. Taken even in a field (F11 types nothing).
addEventListener('keydown', (e) => {
  if (e.key !== 'F11' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;   // keys: fullscreen
  e.preventDefault();
  if (!e.repeat) toggleFullscreen();
});

const PANEL_NAMES = { world: 'World (catalog · ground · sky)', profile: 'Profile', actions: 'Action bar', debug: 'Debug', settings: 'Settings', console: 'Console (scripts)', chat: 'Chat' };
const panelName = (id) => PANEL_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

function menu(label, items) {
  const wrap = el('span', 'edit-menu');
  const b = el('button', 'edit-btn', `${label} ▾`);
  const pop = el('div', 'edit-menu-pop'); pop.hidden = true;
  const makeLeaf = (it) => {
    const row = el('button', 'edit-menu-item');
    const [txt, key] = it.label.split('\t');
    row.append(el('span', '', txt)); if (key) row.append(el('kbd', '', key));
    if (it.title) row.title = it.title;
    if (it.disabled) { row.disabled = true; row.style.opacity = '0.45'; }
    else {
      if (it.limited) { row.setAttribute('aria-disabled', 'true'); row.style.opacity = '0.45'; }
      row.onclick = () => { closeMenus(); it.run(); };
    }
    return row;
  };
  b.onclick = (e) => {
    e.stopPropagation();
    const open = pop.hidden;
    closeMenus();
    if (!open) return;
    pop.innerHTML = '';
    const closeSubs = (except = null) => {
      for (const s of pop.querySelectorAll('.edit-submenu-pop')) if (s !== except) s.hidden = true;
      for (const t of pop.querySelectorAll('.edit-menu-item.sub-open')) if (t.nextElementSibling !== except) t.classList.remove('sub-open');
    };
    for (const it of items()) {
      if (Array.isArray(it.children)) {
        const subWrap = el('div', 'edit-menu-sub');
        const row = el('button', 'edit-menu-item');
        row.dataset.submenu = it.label.toLowerCase();
        row.append(el('span', '', it.label), el('span', 'edit-sub-arrow', '▸'));
        if (it.title) row.title = it.title;
        const subPop = el('div', 'edit-submenu-pop'); subPop.hidden = true;
        for (const ch of it.children) subPop.append(makeLeaf(ch));
        const openSub = () => {
          closeSubs(subPop);
          subPop.hidden = false;
          row.classList.add('sub-open');
          const r = subPop.getBoundingClientRect();
          subPop.classList.toggle('flip-left', r.right > innerWidth - 8);
        };
        subWrap.onmouseenter = openSub;
        row.onclick = (ev) => { ev.stopPropagation(); if (subPop.hidden) openSub(); else closeSubs(); };
        subWrap.append(row, subPop);
        pop.append(subWrap);
      } else {
        const row = makeLeaf(it);
        row.onmouseenter = () => closeSubs();
        pop.append(row);
      }
    }
    pop.hidden = false;
  };
  wrap.append(b, pop);
  return wrap;
}
function closeMenus() { for (const p of document.querySelectorAll('.edit-menu-pop, .edit-submenu-pop')) p.hidden = true; for (const t of document.querySelectorAll('.edit-menu-item.sub-open')) t.classList.remove('sub-open'); for (const p of document.querySelectorAll('.edit-space-pop')) p.remove(); }
addEventListener('pointerdown', (e) => { if (!(e.target instanceof Element && e.target.closest('.edit-menu, .edit-space-pop'))) closeMenus(); }, true);
const menuOpen = () => [...document.querySelectorAll('.edit-menu-pop')].some((p) => !p.hidden) || !!document.querySelector('.edit-space-pop');
addEventListener('keydown', (e) => { if (e.key !== 'Escape' || !menuOpen()) return; closeMenus(); e.preventDefault(); e.stopImmediatePropagation(); }, true);

function dragSplit(handle, onDelta) {
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    let lx = e.clientX, ly = e.clientY;
    try { handle.setPointerCapture(e.pointerId); } catch { }
    const move = (ev) => { onDelta(ev.clientX - lx, ev.clientY - ly); lx = ev.clientX; ly = ev.clientY; apply(); };
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); save(); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
  });
}

function paintTools() {
  if (!els) return;
  for (const b of els.tools.querySelectorAll('.edit-tool')) b.classList.toggle('on', b.dataset.tool === getTool());
}

const TOOLS_H = () => TOOLS.length * 36 + 16;
let dockOpen = false;
function fitDock(TOP) {
  const dock = document.getElementById('dock'); if (!dock) return TOP;
  const wrench = dock.querySelector('button[data-toggles="edit"]');
  let more = dock.querySelector('.dock-more');
  if (!more) {
    more = document.createElement('button'); more.className = 'dock-more'; more.title = 'more panels';
    more.innerHTML = '<svg width="20" height="6" viewBox="0 0 20 6" aria-hidden="true"><circle cx="3" cy="3" r="2.4" fill="currentColor"/><circle cx="10" cy="3" r="2.4" fill="currentColor"/><circle cx="17" cy="3" r="2.4" fill="currentColor"/></svg>';
    more.onclick = (e) => { e.stopPropagation(); dockOpen = !dockOpen; apply(); };
    dock.insertBefore(more, wrench ?? dock.querySelector('.dock-grip'));
  }
  for (const b of dock.querySelectorAll('.edit-overflow')) b.classList.remove('edit-overflow');
  const panelBtns = [...dock.querySelectorAll('button[data-toggles]')].filter((b) => !b.hidden && b !== wrench);
  more.hidden = !panelBtns.length;
  more.classList.toggle('on', dockOpen);
  more.setAttribute('aria-expanded', String(dockOpen));
  const bottom = () => dock.getBoundingClientRect().bottom;
  if (!dockOpen) { for (const b of panelBtns) b.classList.add('edit-overflow'); more.title = `show the ${panelBtns.length} panel buttons`; return bottom(); }
  const limit = innerHeight - TOOLS_H();
  for (let i = panelBtns.length - 1; i >= 0 && bottom() > limit; i--) panelBtns[i].classList.add('edit-overflow');
  const folded = dock.querySelectorAll('.edit-overflow').length;
  more.title = folded ? `fold the panel buttons away (${folded} didn't fit: HUD Panels ▾ in the bar has them)` : 'fold the panel buttons away';
  return bottom();
}
function unfitDock() {
  const dock = document.getElementById('dock');
  dock?.querySelector('.dock-more')?.remove();
  for (const b of document.querySelectorAll('#dock .edit-overflow')) b.classList.remove('edit-overflow');
}

let narrowTab = 'hierarchy';
let hidChatForNarrow = false;
let wasNarrow = false;
const isNarrowSee = () => workspaceMode() === 'see' && (innerWidth < 720 || !editSurface());
function apply() {
  if (!els || !on) return;
  const readOnly = workspaceMode() === 'see';
  const narrow = isNarrowSee();
  const { top, tools, left, right, split, lsplit, rsplit, tabs, rtabs, strip, menus, undoBtn, roTabs, roLeave } = els;
  const rtab = readOnly ? 'inspector' : (RTABS.some(([id]) => id === L.rightTab) && getFrame(L.rightTab) ? L.rightTab : 'inspector');
  right.dataset.tab = rtab;
  for (const b of rtabs.children) b.classList.toggle('on', b.dataset.tab === rtab);
  for (const [id] of RTABS) { const f = getFrame(id); if (f) f.el.style.flex = id === rtab ? '1 1 0' : ''; }
  const TOP = 40, RAIL = 42;
  top.style.cssText = `left:0; right:0; top:0; height:${TOP}px`;
  const dockBottom = fitDock(TOP);
  roLeave.textContent = narrow && !editSurface() ? 'leave' : 'leave (B)';
  const chat = getFrame('chat');
  if (narrow) {
    tools.hidden = true; lsplit.hidden = true; rsplit.hidden = true;
    menus.hidden = true; undoBtn.hidden = true; roTabs.hidden = false;
    tabs.hidden = true; rtabs.hidden = true;
    for (const b of roTabs.children) b.classList.toggle('on', b.dataset.roTab === narrowTab);
    const sheetH = Math.min(Math.round(innerHeight * 0.44), 340);
    const showList = narrowTab === 'hierarchy';
    left.hidden = !showList;
    right.hidden = showList;
    const sheetCss = `left:0; right:0; top:auto; bottom:0; width:auto; height:${sheetH}px; border-left:none; border-right:none; border-top:1px solid var(--e-line)`;
    left.style.cssText = sheetCss;
    right.style.cssText = sheetCss;
    document.body.style.setProperty('--edit-left-edge', '0px');
    document.body.style.setProperty('--edit-right-w', '0px');
    // Keep chat floating in narrow mode (hierarchy fills the sheet and Details hides `left`), so reopening it via
    // ••• → Chat puts it on screen above the sheet on both tabs.
    if (chat?.docked === left) { chat.el.style.flex = ''; chat.undock(); }
    // Auto-hide chat only on entering narrow mode so a phone user who explicitly reopens chat can keep it open.
    if (!wasNarrow) {
      wasNarrow = true;
      if (chat?.visible) { hidChatForNarrow = true; chat.hide(); }
    }
    left.dataset.tab = 'hierarchy';
    for (const b of tabs.children) b.classList.toggle('on', b.dataset.tab === 'hierarchy');
    const hh = left.clientHeight;
    for (const [id] of TABS) { const f = getFrame(id); if (f) f.el.style.flex = id === 'hierarchy' ? `0 0 ${Math.max(0, hh)}px` : ''; }
    split.hidden = true;
    fitSeat();
    placeStatusChips();
    return;
  }
  wasNarrow = false;
  tools.hidden = false; lsplit.hidden = false; rsplit.hidden = false;
  left.hidden = false; right.hidden = false;
  const hideWrites = readOnly || !Edits.hasBuildRights();
  menus.hidden = false; undoBtn.hidden = hideWrites; roTabs.hidden = true;
  const createBtn = menus.querySelector('[data-menu="create"]');
  if (createBtn) createBtn.hidden = hideWrites;
  for (const b of tools.children) b.hidden = hideWrites && b.dataset.tool !== 'select';
  tabs.hidden = false; rtabs.hidden = false;
  tools.style.cssText = `left:0; top:${TOP}px; bottom:0; width:${RAIL}px; padding-top:${Math.max(46, Math.round(dockBottom - TOP + 8))}px`;
  strip.style.cssText = `left:${RAIL + Math.round(L.leftW)}px; right:${Math.round(L.rightW)}px; top:${TOP}px`;
  els.vbar.style.cssText = `left:${RAIL + Math.round(L.leftW) + 8}px; top:${TOP + 8 + (els.strip.hidden ? 0 : 30)}px`;
  const leftW = Math.round(L.leftW), rightW = Math.round(L.rightW);
  left.style.cssText = `left:${RAIL}px; top:${TOP}px; bottom:0; width:${leftW}px`;
  right.style.cssText = `right:0; top:${TOP}px; bottom:0; width:${rightW}px`;
  lsplit.style.cssText = `left:${RAIL + leftW - 3}px; top:${TOP}px; bottom:0`;
  rsplit.style.cssText = `right:${rightW - 3}px; top:${TOP}px; bottom:0`;
  document.body.style.setProperty('--edit-left-edge', `${RAIL + leftW}px`);
  document.body.style.setProperty('--edit-right-w', `${rightW}px`);
  if (chat && chat.docked !== left) chat.dock(left);
  if (hidChatForNarrow) { hidChatForNarrow = false; if (chat && !chat.visible) chat.show(); }
  const chatOn = !!chat?.visible;
  const tab = readOnly ? 'hierarchy' : (TABS.some(([id]) => id === L.leftTab) && getFrame(L.leftTab) ? L.leftTab : 'build');
  left.dataset.tab = tab;
  for (const b of tabs.children) b.classList.toggle('on', b.dataset.tab === tab);
  const hh = (chatOn ? Math.round(left.clientHeight * L.leftSplit) : left.clientHeight) - (tabs.hidden ? 0 : tabs.offsetHeight);
  for (const [id] of TABS) { const f = getFrame(id); if (f) f.el.style.flex = id === tab ? `0 0 ${Math.max(0, hh)}px` : ''; }
  split.hidden = !chatOn;
  if (chat) chat.el.style.flex = '1 1 0';
  fitSeat();
  placeStatusChips();
  if (!readOnly) paintStrip();
}

let seatTimer = 0;
const WORKSPACE_OWN = new Set(['build', 'hierarchy', 'inspector', 'attributes', 'history', 'chat', 'world']);
const loosePanels = () => allFrames().filter((f) => f?.id && !WORKSPACE_OWN.has(f.id) && typeof f.show === 'function');
let playPanels = null;
const PANELS_KEY = 'ew.edit.panels';
function readPanels() { try { const v = JSON.parse(localStorage.getItem(PANELS_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } }
function savePanels(ids) { try { localStorage.setItem(PANELS_KEY, JSON.stringify(ids)); } catch { } }
let enteredMode = null;
function enter(mode = 'edit') {
  if (on) exit();
  const readOnly = mode === 'see';
  const { top, left, right, tabs, rtabs, view, mode: modeEl, roLeave, strip } = build();
  on = true;
  dockOpen = false;
  enteredMode = mode;
  top.hidden = false;
  // Keep viewport/free-cam/wireframe chrome hidden in inspector mode (no wireframe/free-cam advantage);
  // modeEl is the right-aligned active-tool-name readout (getTool()), hidden here so it doesn't crowd leave (B).
  els.vbar.hidden = readOnly;
  strip.hidden = true;
  view.hidden = readOnly;
  modeEl.hidden = readOnly;
  for (const b of tabs.children) b.hidden = readOnly && b.dataset.tab !== 'hierarchy';
  for (const b of rtabs.children) b.hidden = readOnly && b.dataset.tab !== 'inspector';
  roLeave.hidden = !readOnly;
  document.body.classList.add('edit-workspace');
  bus.emit('dock-moved');
  const bd = getFrame('build'), h = getFrame('hierarchy'), i = getFrame('inspector'), c = getFrame('chat');
  const hs = getFrame('history'), at = getFrame('attributes');
  if (readOnly) {
    narrowTab = selection().length ? 'inspector' : 'hierarchy';
    h?.dock(left);
    left.prepend(tabs, ...[h?.el].filter(Boolean));
    i?.dock(right);
    right.prepend(rtabs, ...[i?.el].filter(Boolean));
  } else {
    bd?.dock(left); h?.dock(left);
    left.prepend(tabs, ...[bd?.el, h?.el].filter(Boolean));
    i?.dock(right); at?.dock(right); hs?.dock(right);
    right.prepend(rtabs, ...[i?.el, at?.el, hs?.el].filter(Boolean));
  }
  if (c) { prevChat = c.visible; if (!isNarrowSee()) { c.dock(left); if (!c.visible) c.show(); } }
  playPanels = loosePanels().filter((f) => f.visible).map((f) => f.id);
  for (const f of loosePanels()) if (f.visible) f.hide();
  if (!readOnly) for (const id of readPanels()) getFrame(id)?.show();
  const w = getFrame('world');
  prevWorld = !!w?.visible;
  if (w?.visible) w.hide();
  apply();
  requestAnimationFrame(() => requestAnimationFrame(() => { fitSeat(); placeStatusChips(); }));
  clearInterval(seatTimer); seatTimer = setInterval(() => { fitSeat(); apply(); }, 1000);
}
function exit() {
  if (!els || !on) return;
  const wasReadOnly = enteredMode === 'see';
  on = false;
  enteredMode = null;
  hidChatForNarrow = false;
  wasNarrow = false;
  clearInterval(seatTimer); seatTimer = 0;
  const { top, tools, left, right, lsplit, rsplit, strip } = els;
  for (const e of [top, tools, left, right, lsplit, rsplit, strip]) e.hidden = true;
  els.vbar.hidden = true;
  document.body.classList.remove('edit-workspace');
  unfitDock();
  bus.emit('dock-moved');
  setShade('shaded');
  if (isolating()) setIsolate(null, (id) => replica.st?.entities?.[id]?.c?.parent?.to ?? null, Object.keys(replica.st?.entities ?? {}));
  const c = getFrame('chat');
  for (const f of [getFrame('build'), getFrame('hierarchy'), getFrame('inspector'), getFrame('attributes'), getFrame('history'), c]) { if (f) { f.el.style.flex = ''; f.undock(); } }
  if (c && prevChat != null) c[prevChat ? 'show' : 'hide']();
  if (!wasReadOnly) savePanels(loosePanels().filter((f) => f.visible).map((f) => f.id));
  for (const f of loosePanels()) if (f.visible) f.hide();
  for (const id of playPanels ?? []) getFrame(id)?.show();
  playPanels = null;
  if (prevWorld) getFrame('world')?.show();
  prevChat = prevWorld = null;
  closeMenus();
  placeStatusChips();
}

export function initEditLayout() {
  bus.on('build-mode', (_on, m) => { const mode = m !== undefined ? m : workspaceMode(); if (mode) enter(mode); else exit(); });
  bus.on('selection', () => { if (on && isNarrowSee() && selection().length) { narrowTab = 'inspector'; apply(); } });
  return { apply, isOn: () => on, mode: () => workspaceMode() };
}

export const editLayoutDebug = () => ({ on, mode: workspaceMode(), layout: { ...L }, tool: getTool(), tab: els?.left.dataset.tab ?? null,
  docked: allFrames().filter((f) => f.docked).map((f) => f.id) });

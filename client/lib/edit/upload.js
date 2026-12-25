import { enc } from '../../../shared/protocol/names.js';
import * as OP from '../../../shared/requests.js';
import { CONFIG, report } from '../base.js';
import { net } from '../net.js';
import { libLabels } from '../assets.js';
import { pickFile } from '../realize/pictures.js';
import { toast } from '../ui/ui.js';
import { holdGhost } from './build.js';
import { switchAvatar } from './catalog.js';
import { getMyAvatarName } from '../player/my-body.js';
import { rightsKnown, hasBuildRights, sendOps } from './writes.js';

const CAP_MB = 100;
const DROPPED = 'the connection dropped, so please try again';
const mayBuild = () => !rightsKnown() || hasBuildRights();

function whyNot(file, kind) {
  if (!/\.(glb|vrm)$/i.test(file.name)) return 'only .glb and .vrm files can be uploaded this way';
  if (file.size > CAP_MB * 1e6) return `it's ${(file.size / 1e6).toFixed(1)} MB, and a file can be up to ${CAP_MB} MB`;
  if (kind === 'model' && !mayBuild()) return 'you can\'t build in this world, so a model can\'t be added. If it\'s an avatar, use Upload… in Profile › Avatars';
  return null;
}

// XMLHttpRequest: fetch reports no upload progress
function post(file, kind, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/upload?${new URLSearchParams({ as: kind, name: file.name })}`);
    if (CONFIG.token) x.setRequestHeader('authorization', `Bearer ${CONFIG.token}`);
    x.upload.onprogress = (e) => onProgress(e.loaded / e.total);
    x.onload = () => (x.status === 200 ? resolve(x.responseText) : reject(new Error(x.responseText || `the server answered ${x.status}`)));
    x.onerror = () => reject(new Error(DROPPED));
    x.send(file);
  });
}

/** The name server/upload.ts gives an avatar's file. */
const avatarName = (file) => file.name.replace(/\.(?:vrm|glb)$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'unnamed';

async function store(job, onProgress) {
  if (job.kind === 'avatar' && !job.replace) {
    const name = avatarName(job.file), roster = await fetch('/avatars').then((r) => r.json()).catch(() => { throw new Error(DROPPED); });
    if (roster.some((a) => a.name === name)) { job.taken = name; throw new Error(`there's already an avatar called "${name}" here. To replace it, upload this file on its own`); }
  }
  const { path, name } = JSON.parse(await post(job.file, job.kind, onProgress));
  if (job.kind === 'avatar') {
    if (name === getMyAvatarName()) toast(`Your avatar "${name}" is replaced.`);
    else toast(`Your avatar "${name}" is uploaded. It's in World › Avatar too.`, 'info', 30000, { label: 'Wear it', onClick: () => switchAvatar(path, name) });
    return;
  }
  const label = job.file.name.replace(/\.glb$/i, '');
  libLabels.set(path, label);
  if (net.myRights?.gen !== false) {
    const r = await sendOps([OP.set('@world', `assets:${enc(path)}`, { name: label, path })], { what: `add ${label} to this world's assets`, expect: false });
    if (!r.ok) throw new Error('it was uploaded, but this world didn\'t add it');
  }
  job.model = [path, label];
}

const row = ({ file, why, done, sent }) => (why ? `✗ ${file.name}: ${why}` : done ? `✓ ${file.name}`
  : `${file.name}: ${sent === undefined ? 'waiting' : sent < 1 ? `${Math.floor(sent * 100)}%` : 'checking…'}`);

async function uploadAll(files, as, replace) {
  const jobs = files.map((file) => { const kind = as ?? (/\.vrm$/i.test(file.name) ? 'avatar' : 'model'); return { file, kind, replace, why: whyNot(file, kind) }; });
  const rows = () => jobs.map(row).join('\n');
  const todo = jobs.filter((j) => !j.why);
  const progress = todo.length ? toast(rows(), 'info', 864e5) : null;
  for (const job of todo) {
    const at = (sent) => { job.sent = sent; progress.say(rows()); };
    at(0);
    try { await store(job, at); job.done = true; } catch (e) { job.why = e.message; }
  }
  progress?.dismiss();
  const models = jobs.filter((j) => j.model).map((j) => j.model), alone = todo.filter((j) => j.kind === 'model').length === 1;
  const note = models.length && !alone
    ? `\n${models.length} model${models.length > 1 ? 's' : ''} ${net.myRights?.gen === false ? 'uploaded' : 'added to this world\'s assets'}. To place one, search the library in Build for its name.` : '';
  if (jobs.length === 1 && jobs[0].taken) {
    toast(`There's already an avatar called "${jobs[0].taken}" here. Uploading yours replaces it for everybody who wears it.`, 'warn', 30000, { label: 'Replace it', onClick: () => uploadFiles(files, 'avatar', true) });
  } else if (jobs.length > 1 || jobs[0].why) toast(rows() + note, jobs.some((j) => j.why) ? 'warn' : 'info', 15000);
  if (alone && models.length) await holdGhost(...models[0]);
}

let queue = Promise.resolve();
function uploadFiles(files, as, replace) {
  const now = [...files];   // a drop's own list empties once its event is over
  if (now.length) queue = queue.then(() => uploadAll(now, as, replace)).catch((e) => report('upload', e));
}
export const chooseAvatars = async () => uploadFiles(await pickFile('.vrm,.glb', true), 'avatar');
export const chooseModels = async () => uploadFiles(await pickFile('.glb', true));

const outline = document.createElement('div');
outline.className = 'drop-outline';
let pageDrag = false;
const bringsFiles = (e) => !pageDrag && e.dataTransfer.types.includes('Files');
const hide = () => outline.remove();
addEventListener('dragstart', (e) => { pageDrag = true; e.target.addEventListener('dragend', () => { pageDrag = false; }, { once: true }); }, true);
addEventListener('dragover', (e) => {
  e.preventDefault();
  if (outline.isConnected || !bringsFiles(e)) return;
  outline.textContent = `Drop to upload\n.vrm: an avatar to wear${mayBuild() ? ' · .glb: a model to place' : ''} · up to ${CAP_MB} MB each${mayBuild() ? '' : '\nYou can\'t build in this world, so models can\'t be added'}`;
  document.body.append(outline);
}, true);
addEventListener('dragleave', (e) => { if (!e.relatedTarget) hide(); }, true);
// a browser sends no pointer moves during a drag, so one means it is over, even if Escape sent no dragleave
addEventListener('pointermove', hide, true);
addEventListener('drop', (e) => {
  e.preventDefault(); hide();
  if (!bringsFiles(e)) return;
  e.stopPropagation();
  uploadFiles(e.dataTransfer.files);
}, true);

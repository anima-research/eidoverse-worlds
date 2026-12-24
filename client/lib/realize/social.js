import { state, onWorldChange } from '../state.js';
import { applyGrantState } from '../world.js';
import { logChat } from '../ui/chat.js';
import { replayRecentChat } from './recent-chat.js';

function reconcileSocial() {
  const st = state.st;
  for (const [id, rec] of Object.entries(st.roles ?? {})) applyGrantState(id, rec);
  replayRecentChat();
}

function onWorld({ key, ids }) {
  const st = state.st;
  if (key === 'roles') for (const id of ids ?? Object.keys(st.roles ?? {})) applyGrantState(id, st.roles?.[id] ?? null);
}



export function initSocialRealizer() {
  onWorldChange((ev) => {
    if (ev.type === 'hydrated') reconcileSocial();
    else if (ev.type === 'world') onWorld(ev);
  });
  return true;
}

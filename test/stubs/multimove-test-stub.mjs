// multimove-test substitutes this for edit/multimove.js's hosted imports (core, world, net, colliders, writes, inspect).
import * as THREE_ from 'three';
export const THREE = THREE_;
export const entities = new Map();
export const bags = new Map();   // id → components (a row sets one's pivot)
export const bagOf = (id) => bags.get(id) ?? null;
export const drags = [];
export const sendDrag = (...a) => { drags.push(a); };
export const reindexed = [];
export const reindexCollider = (id) => { reindexed.push(id); };
export const compsOf = (id) => ({ id });
export const sendOps = () => {};
export const flashHint = () => {};
export const records = new Map();   // id → a fold record (a row gives one with no object its parent)
export const foldRecord = (id) => records.get(id) ?? null;

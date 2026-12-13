// core-stub plus a stand-in PointShadowNode, so lightrig's casting slot takes pointshadow.js's node headless
// (test/client/lamp-slot-policy-test.mjs). Every other export is core-stub's (a local export shadows the star).
import { THREE as BASE } from './core-stub.mjs';
export * from './core-stub.mjs';
class PointShadowNode { constructor(light) { this.light = light; } }
export const THREE = Object.freeze({ ...BASE, PointShadowNode });

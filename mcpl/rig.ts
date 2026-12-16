import * as THREE from "three";
import { rigMath } from "../shared/rig.js";
export { glbJson, humanBones, isVrm0, PARENT, GLB_MAX_JSON, MAX_GLTF_NODES, walkGltfGraph } from "../shared/rig.js";
export const { worldPositions, worldRotations, makeAvatar, makeContactAnchorCtx, contactAnchorCtxForGltf, stature } = rigMath(THREE);

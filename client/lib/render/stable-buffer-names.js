/**
 * three r186 names an unnamed shader buffer after a page-wide counter (`NodeBuffer_750418`), so two identical shaders
 * have different text and are built twice. This names it by its place in its own shader instead.
 * three has its own cure from r187 (https://github.com/mrdoob/three.js/pull/34872): on that version delete this file,
 * its call in core.js and the "buffer names" rows of test/client/render-boot-test.ts.
 */
const FOR = '186', BUFFERS = new Set(['buffer', 'storageBuffer', 'indirectStorageBuffer']), STABLE = Symbol('stable buffer names');

/** Call before the renderer draws. Answers whether the names are stable now: any other three is left as it is. */
export function stableBufferNames({ REVISION, WGSLNodeBuilder, GLSLNodeBuilder }) {
  if (REVISION !== FOR) return false;
  const wgsl = WGSLNodeBuilder.prototype, glsl = GLSLNodeBuilder.prototype;
  if (Object.hasOwn(wgsl, STABLE)) return true;

  const wgslUniform = wgsl.getUniformFromNode;
  wgsl.getUniformFromNode = function (node, type, stage, name) {
    return wgslUniform.call(this, node, type, stage, name || (BUFFERS.has(type) ? `NodeBuffer_${this.uniforms.index}` : name));
  };

  // WebGL finds a buffer by its name, and three hands a shared group's buffers, already named, from one shader to the
  // next: those keep three's name. So does compute, where three keeps one shader's output buffers for every shader with the same text.
  const glslUniform = glsl.getUniformFromNode, glslUniforms = glsl.getUniforms, blocks = new WeakMap();
  glsl.getUniformFromNode = function (node, type, stage, name) {
    const index = this.uniforms.index, own = node.name, uniform = glslUniform.call(this, node, type, stage, name);
    if (type !== 'buffer' || stage === 'compute' || node.groupNode.shared || this.uniforms.index === index) return uniform;
    const block = `NodeBuffer_${index}`;
    node.name = own; uniform.name = `buffer${index}`; blocks.set(uniform, block);
    this.getDataFromNode(node, stage, this.globalCache).uniformGPU.name = block;
    return uniform;
  };
  glsl.getUniforms = function (stage) {   // three writes the block's name from the node, which other shaders use too
    const named = this.uniforms[stage].filter((u) => blocks.has(u)), own = named.map((u) => u.node.name);
    for (const u of named) u.node.name = blocks.get(u);
    try { return glslUniforms.call(this, stage); } finally { named.forEach((u, i) => { u.node.name = own[i]; }); }
  };
  wgsl[STABLE] = true;
  return true;
}

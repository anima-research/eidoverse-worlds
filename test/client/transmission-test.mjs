// Transmission: does a transmissive material reach the renderer in a class
// that can DRAW it, and does the value survive the trip?
//
// It CALLS prepareObject() on a real mesh with a real MeshPhysicalMaterial and
// asserts on the material that comes back: a source-regex version still passed
// with `if (k === 'transmission') continue;` injected into the upgrade. No regex
// over source, no path outside this repo.
//
// The failure it guards is silent and looks like missing geometry: a plain
// MeshPhysicalMaterial with transmission > 0 arrives with every value correct
// -- visible: true, mesh present, triangles counted -- and renders as nothing,
// because three's WebGPU renderer only builds the transmission graph for
// MeshPhysicalNodeMaterial.

import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from "../gate/suite.ts";
// import.meta.dir is a plain filesystem path; a `file:` URL string reaches
// readFile as a literal name and ENOENTs on a stub that is right there (seen
// only on a COLD module cache, which is when a mutation run happens).
const HERE = import.meta.dir;
const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({
  name: 'core-stub',
  setup(build) {
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
  },
});

const { THREE } = await import('../stubs/core-stub.mjs');

// The stand-in for MeshPhysicalNodeMaterial lives in core-stub.mjs, which owns
// the THREE namespace it re-exports (a module namespace object is frozen).

const { prepareObject } = await import('../../client/lib/render/materials.js');

const S = suite("transmission");
const check = (name, ok, note) => S.check(name, ok, note);

/** A mesh wearing one material, run through the real factory. */
function prepared(mat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  const root = new THREE.Group();
  root.add(m);
  prepareObject(root, { kind: 'model' });
  return Array.isArray(m.material) ? m.material[0] : m.material;
}

console.log('TRANSMISSION -- a correct file the renderer could not honour');
{
  const src = new THREE.MeshPhysicalMaterial({ name: 'Glass' });
  src.transmission = 0.95;
  src.ior = 1.52;
  src.thickness = 0.06;
  src.roughness = 0.05;
  src.metalness = 0;
  src.color.setRGB(0.96, 0.98, 1.0);
  src.specularIntensity = 1;
  const out = prepared(src);

  check('a transmissive material is upgraded to a NODE material',
        out?.isNodeMaterial === true, `got ${out?.constructor?.name}`);
  check('...specifically MeshPhysicalNodeMaterial',
        out?.isMeshPhysicalNodeMaterial === true, `got ${out?.constructor?.name}`);

  // THE REGRESSION mica injected. `transmission` is a PROTOTYPE ACCESSOR on
  // MeshPhysicalMaterial, so a copy loop over Object.keys() silently drops the
  // one value the upgrade exists to carry -- producing a node material with
  // ior and thickness intact and transmission 0: the same invisibility for a
  // new reason. This is the check that goes red for that.
  check('TRANSMISSION SURVIVES the upgrade (the accessor bug)',
        out?.transmission === 0.95, `got ${out?.transmission}`);
  check('ior survives', out?.ior === 1.52, `got ${out?.ior}`);
  check('thickness survives', out?.thickness === 0.06, `got ${out?.thickness}`);
  check('roughness and metalness survive',
        out?.roughness === 0.05 && out?.metalness === 0);
  check('specularIntensity survives', out?.specularIntensity === 1,
        `got ${out?.specularIntensity}`);
  check('the name survives (lightrig and gltf_materials dispatch on it)',
        out?.name === 'Glass', `got ${out?.name}`);
  check('it is in the transparent pass', out?.transparent === true);

  // Colour/Vector types must be COPIED, not shared: assigning them would leave
  // the new material pointing at the old one's Color instance, so a later tweak
  // to either would silently move the other.
  check('colour came across by VALUE, not by reference',
        out?.color !== src.color
        && Math.abs(out.color.r - 0.96) < 1e-6
        && Math.abs(out.color.b - 1.0) < 1e-6);
}

console.log('\nAND ONLY TRANSMISSIVE MATERIALS -- node materials compile dearer');
{
  const opaque = new THREE.MeshPhysicalMaterial({ name: 'GOLD' });
  opaque.metalness = 1; opaque.roughness = 0.26;
  const out = prepared(opaque);
  check('an opaque MeshPhysicalMaterial is left alone',
        out?.isNodeMaterial !== true, `got ${out?.constructor?.name}`);
  check('...with its values untouched',
        out?.metalness === 1 && out?.roughness === 0.26);

  const std = new THREE.MeshStandardMaterial({ name: 'RAVEN' });
  const outStd = prepared(std);
  check('a MeshStandardMaterial is left alone too',
        outStd?.isNodeMaterial !== true, `got ${outStd?.constructor?.name}`);
}

console.log('\nSHARING -- one source material, one replacement');
{
  // Two meshes wearing THE SAME material must come back wearing the same
  // replacement. A WeakSet could record that a material had been upgraded but
  // not what to, so each mesh built its own node material: double the shader
  // objects for one look, and an author editing the shared material would move
  // one mesh and not the other (mica: replacementShared:false).
  const src = new THREE.MeshPhysicalMaterial({ name: 'Glass' });
  src.transmission = 0.9; src.ior = 1.5;
  const a = new THREE.Mesh(new THREE.BoxGeometry(), src);
  const b = new THREE.Mesh(new THREE.BoxGeometry(), src);
  const root = new THREE.Group(); root.add(a); root.add(b);
  prepareObject(root, { kind: 'model' });
  check('both meshes were upgraded', a.material.isNodeMaterial && b.material.isNodeMaterial);
  check('...to the SAME replacement, not one each', a.material === b.material,
        a.material === b.material ? '' : 'two node materials for one source');
  check('...carrying the value', a.material.transmission === 0.9);

  // And a mesh added LATER, in a separate pass, still shares.
  const c = new THREE.Mesh(new THREE.BoxGeometry(), src);
  const root2 = new THREE.Group(); root2.add(c);
  prepareObject(root2, { kind: 'model' });
  check('a mesh prepared in a later pass shares it too', c.material === a.material);
}

console.log('\nIDEMPOTENCE -- prepareObject runs on every load and hot-swap');
{
  const m = new THREE.MeshPhysicalMaterial({ name: 'Glass' });
  m.transmission = 0.5;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), m);
  const root = new THREE.Group(); root.add(mesh);
  prepareObject(root, { kind: 'model' });
  const first = mesh.material;
  prepareObject(root, { kind: 'model' });
  check('a second pass does not re-upgrade (or churn the material)',
        mesh.material === first);
  check('...and the value is still there', mesh.material.transmission === 0.5);
}

S.done();

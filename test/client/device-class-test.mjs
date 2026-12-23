// The device class (client/lib/render/device-class.js) as a pure table: real-looking user agents, WebGPU adapter infos
// and ANGLE / native GL renderer strings in, 'low' | 'medium' | 'high' out. With ?autotier=1 the settings' Auto starts here,
// so the rule that matters most is the last one: anything unrecognised is 'medium', what every machine gets without it.
import { classifyDevice, gatherDeviceInputs } from '../../client/lib/render/device-class.js';
import { suite } from "../gate/suite.ts";

const S = suite("device-class");
const check = (name, ok, note) => S.check(name, ok, note);

const WIN_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const LINUX_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QUEST = 'Mozilla/5.0 (Linux; Android 12; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0.0.0 SamsungBrowser/4.0 Chrome/130.0.0.0 Mobile VR Safari/537.36';
const QUEST_DESKTOP_MODE = 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0 Chrome/130.0.0.0 VR Safari/537.36';
const PICO = 'Mozilla/5.0 (Linux; Android 10; Pico Neo3 Link) AppleWebKit/537.36 Chrome/105 Mobile VR Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const gpu = (vendor, architecture = '', description = '', extra = {}) => ({ vendor, architecture, device: '', description, isFallbackAdapter: false, ...extra });
const rows = [
  // [name, input, expected]
  ['a Quest browser is low (standalone headset), even with a strong-looking adapter', { userAgent: QUEST, adapter: gpu('qualcomm', 'adreno-7xx') }, 'low'],
  ['a Pico browser is low', { userAgent: PICO }, 'low'],
  // xr.js's shape excludes a desktop OS token, and the Quest browser's "desktop mode" UA carries "Linux x86_64": it reads
  // as a PC there (foveation 0) and as medium here. Pinned so the shape stays the house's.
  ['a Quest browser in desktop mode (X11; Linux x86_64) is medium, as xr.js reads it', { userAgent: QUEST_DESKTOP_MODE }, 'medium'],
  ['an iPhone is low', { userAgent: IPHONE, adapter: gpu('apple', 'common-3') }, 'low'],
  ['Android Chrome is low', { userAgent: ANDROID, glRenderer: 'Adreno (TM) 740' }, 'low'],
  ['Intel UHD on WebGPU (vendor/architecture only, as Chrome reports it) is medium', { userAgent: WIN_EDGE, adapter: gpu('intel', 'gen-12lp') }, 'medium'],
  ['Intel UHD on ANGLE/D3D11 is medium', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics (0x00009A60) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'medium'],
  ['Intel Iris Xe is medium', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'medium'],
  ['Intel Meteor Lake "Arc(TM) Graphics" (integrated) is medium', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (Intel, Intel(R) Arc(TM) Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'medium'],
  ['Apple M2 on WebGPU is medium', { userAgent: MAC_SAFARI, adapter: gpu('apple', 'metal-3', 'Apple M2') }, 'medium'],
  ['Apple M2 on ANGLE/Metal is medium', { userAgent: MAC_SAFARI, glRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)' }, 'medium'],
  ['RTX 4080 Laptop on WebGPU (vendor nvidia) is high', { userAgent: WIN_EDGE, adapter: gpu('nvidia', 'lovelace', 'NVIDIA GeForce RTX 4080 Laptop GPU') }, 'high'],
  ['RTX 4080 Laptop on WebGPU with a blank description (Chrome default) is high on the vendor alone', { userAgent: WIN_EDGE, adapter: gpu('nvidia', 'lovelace') }, 'high'],
  ['RTX 4080 Laptop on ANGLE/D3D11 is high', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 Laptop GPU (0x000027E0) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'high'],
  ['GTX 1650 on native Linux GL is high', { userAgent: LINUX_CHROME, glRenderer: 'NVIDIA GeForce GTX 1650/PCIe/SSE2' }, 'high'],
  ['Radeon RX 6600 on ANGLE is high', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'high'],
  ['Radeon RX 6600 on WebGPU with a description is high', { userAgent: WIN_EDGE, adapter: gpu('amd', 'rdna-2', 'AMD Radeon RX 6600') }, 'high'],
  ['Radeon Pro 5500M (Mac) is high', { userAgent: MAC_SAFARI, glRenderer: 'ANGLE (AMD, AMD Radeon Pro 5500M OpenGL Engine, OpenGL 4.1)' }, 'high'],
  ['Intel Arc A770 is high', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics (0x000056A0) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'high'],
  ['an AMD APU "AMD Radeon(TM) Graphics" is medium', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001681) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'medium'],
  ['a Ryzen APU "RX Vega 11 Graphics" is medium', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (AMD, AMD Radeon(TM) RX Vega 11 Graphics (0x000015DD) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'medium'],
  ['SwiftShader (WebGL) is low', { userAgent: LINUX_CHROME, glRenderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)' }, 'low'],
  ['SwiftShader (WebGPU, isFallbackAdapter) is low', { userAgent: LINUX_CHROME, adapter: gpu('google', 'swiftshader', '', { isFallbackAdapter: true }) }, 'low'],
  ['a WebGPU fallback adapter with blank strings is low on isFallbackAdapter alone', { userAgent: WIN_EDGE, adapter: gpu('', '', '', { isFallbackAdapter: true }) }, 'low'],
  ['llvmpipe is low', { userAgent: LINUX_CHROME, glRenderer: 'llvmpipe (LLVM 15.0.7, 256 bits)' }, 'low'],
  ['WARP ("Microsoft Basic Render Driver") is low', { userAgent: WIN_EDGE, glRenderer: 'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, 'low'],
  ['empty input is medium', {}, 'medium'],
  ['no argument at all is medium', undefined, 'medium'],
  ['a desktop UA with no adapter and no GL string is medium', { userAgent: WIN_EDGE }, 'medium'],
];
console.log('DEVICE CLASS — the table');
for (const [name, input, want] of rows) {
  const got = classifyDevice(input);
  check(`${name} → ${want}`, got === want, `got ${got}`);
}

console.log('DEVICE CLASS — gathering from a live renderer');
{ const nav = { userAgent: WIN_EDGE };
  const webgpu = { backend: { isWebGPUBackend: true, device: { adapterInfo: { vendor: 'nvidia', architecture: 'lovelace', device: '', description: '', isFallbackAdapter: false } } } };
  const g1 = gatherDeviceInputs(webgpu, nav);
  check('WebGPU: the adapter comes from backend.device.adapterInfo and classifies high', g1.backend === 'webgpu' && g1.adapter?.vendor === 'nvidia' && classifyDevice(g1) === 'high', g1);
  const UNMASKED = 0x9246;
  const gl = { getExtension: (n) => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: UNMASKED } : null),
    getParameter: (p) => (p === UNMASKED ? 'ANGLE (Intel, Intel(R) UHD Graphics (0x00009A60) Direct3D11 vs_5_0 ps_5_0, D3D11)' : 'WebKit WebGL') };
  const g2 = gatherDeviceInputs({ backend: { isWebGLBackend: true, gl } }, nav);
  check('WebGL: the unmasked renderer string is read and classifies medium', g2.backend === 'webgl' && /UHD/.test(g2.glRenderer) && classifyDevice(g2) === 'medium', g2);
  const g3 = gatherDeviceInputs({ backend: { isWebGLBackend: true, gl: { getExtension() { throw new Error('context lost'); } } } }, nav);
  check('a throwing context classifies medium, not a crash', classifyDevice(g3) === 'medium', g3);
  check('no renderer at all classifies medium', classifyDevice(gatherDeviceInputs(null, nav)) === 'medium');
}

S.done();

// The device class, as a pure function: 'low' | 'medium' | 'high'. With ?autotier=1 the settings' Auto starts at it
// (settings.js foundDevice, called by core.js once renderer.init() has a backend and its adapter);
// test/client/device-class-test.mjs runs it over real-looking strings.
//
// Deliberately conservative: only what we can positively recognise moves off 'medium', so an unknown machine gets
// what every machine got before there was a class.
//   low    — a phone or a standalone headset (the shape of xr.js's standalone test: a headset/Android token and no
//            desktop OS token; plus iPhone/iPad/iPod), or a software / fallback adapter (SwiftShader, llvmpipe and
//            the other Mesa software rasterisers, WARP alias "Microsoft Basic Render Driver", isFallbackAdapter).
//   high   — a discrete-class GPU: vendor NVIDIA; or a description / GL renderer string naming RTX, GTX, Quadro,
//            "Radeon RX", "Radeon Pro" or a discrete Intel Arc (A### / B###). Not "Arc(TM) Graphics" or "Arc 140V":
//            Intel brands its Meteor/Lunar Lake integrated GPUs Arc too. Not "RX Vega 11 Graphics": an APU.
//   medium — everything else: Apple M-series, integrated Intel/AMD, anything unrecognised or missing.
// The strings are read locally and never leave the page.
import { gpuName } from '../xr/pc-headset.js';

const STANDALONE = /OculusBrowser|Quest|Pico|Wolvic|Android/i;   // client/lib/xr/xr.js, the fixed-foveation test
const DESKTOP_OS = /Windows|Macintosh|Linux x86/i;
const HANDHELD = /iPhone|iPad|iPod/i;
const SOFTWARE = /SwiftShader|llvmpipe|softpipe|lavapipe|Microsoft Basic Render Driver|\bWARP\b/i;
const DISCRETE = /\b(RTX|GTX|Quadro)\b|Radeon(\(TM\))?\s+(RX|Pro)\b|\bArc(\(TM\))?\s+(Pro\s+)?[AB]\d{3}/i;
const APU = /RX\s+Vega\s+\d+\s+Graphics/i;   // Ryzen 2000/3000G integrated: "AMD Radeon(TM) RX Vega 11 Graphics"

/** @returns {'low'|'medium'|'high'} */
export function classifyDevice({ userAgent = '', adapter = null, glRenderer = '' } = {}) {
  const ua = String(userAgent || '');
  const a = adapter || {};
  const text = [a.vendor, a.architecture, a.device, a.description, glRenderer].filter(Boolean).map(String).join(' | ');
  if ((STANDALONE.test(ua) && !DESKTOP_OS.test(ua)) || HANDHELD.test(ua)) return 'low';
  if (a.isFallbackAdapter === true || SOFTWARE.test(text)) return 'low';
  const nvidia = /^nvidia$/i.test(String(a.vendor || '')) || /\bNVIDIA\b/i.test(String(glRenderer || ''));
  if (nvidia) return 'high';
  if (DISCRETE.test(text) && !APU.test(text)) return 'high';
  return 'medium';
}

/** Graphics memory a page may use here, in MB. No browser says how much there is, so this goes by the device. An iPhone 13 is
 *  said to end the page's graphics at about 300; the others are guesses to start from. */
export function graphicsMemoryLimit({ userAgent: ua = '', touchPoints = 0, ...rest } = {}) {
  if (/iPhone|iPod/i.test(ua)) return 250;
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return 500;   // an iPad calls itself a Mac; no Mac has a touchscreen
  if (/OculusBrowser|Quest|Pico|Wolvic/i.test(ua)) return 1000;
  if (/Android/i.test(ua)) return 500;
  return classifyDevice({ userAgent: ua, ...rest }) === 'high' ? 3000 : 1500;
}

// What classifyDevice reads, gathered from the live renderer (three's WebGPURenderer after init()) and navigator.
// WebGPU: three keeps the device, not the adapter (WebGPUBackend.init), so the info is GPUDevice.adapterInfo
// (isFallbackAdapter lives there since Chrome 136). WebGL: the unmasked renderer string. Anything missing is left
// out, which classifies as 'medium'.
export function gatherDeviceInputs(renderer, nav = globalThis.navigator) {
  const out = { userAgent: nav?.userAgent ?? '', touchPoints: nav?.maxTouchPoints ?? 0, adapter: null, glRenderer: '', backend: null };
  try {
    const be = renderer?.backend;
    if (be?.isWebGPUBackend) {
      out.backend = 'webgpu';
      const i = be.device?.adapterInfo;
      if (i) out.adapter = { vendor: i.vendor ?? '', architecture: i.architecture ?? '', device: i.device ?? '', description: i.description ?? '', isFallbackAdapter: i.isFallbackAdapter === true };
    } else if (be?.isWebGLBackend) {
      out.backend = 'webgl';
      out.glRenderer = gpuName(be.gl) ?? '';
    }
  } catch { /* a lost context or a missing field: classify on what we have */ }
  return out;
}

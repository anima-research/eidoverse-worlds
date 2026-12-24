// THE SKY GUARD: a cloudy sky bakes on the CPU in headless Chromium and has frozen the host (out of memory). Run before any
// module, it starts the page clouds-off: settings.js reads old keys once, so it merges sky.clouds into ew-settings.
export const skyGuard = (clouds = 'off') => `try { const d = JSON.parse(localStorage.getItem('ew-settings') || 'null') ?? { v: 1, set: {} }; d.set['sky.clouds'] = ${JSON.stringify(clouds)}; localStorage.setItem('ew-settings', JSON.stringify(d)); } catch {}`;
export const SKY_GUARD = skyGuard();

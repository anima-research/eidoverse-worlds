// chat-log-test substitutes this for windows.js. The stub is stateful so tests
// can hide the frame and watch the unread counters move. Only what the real frame api has (windows.js makeFrame).
export const frameStub = {
  visible: true,
  body: null,
  badge() {},
  toggle() {},
  show() { this.visible = true; },
};
export function makeFrame() {
  frameStub.el = document.createElement('div');
  frameStub.body = document.createElement('div');
  frameStub.el.append(frameStub.body);
  document.body.append(frameStub.el);
  return frameStub;
}
// dom-quad.js walks the frame registry; nothing to walk in the chat cone
export const allFrames = () => [];
// the real getFrame('chat') returns the chat frame once makeFrame has run
// (windows.js) — ui.js togglePeopleHere goes through it, so returning null
// here would make any test of that path pass without reaching the DOM.
export const getFrame = (id) => (id === 'chat' && frameStub.body ? frameStub : null);

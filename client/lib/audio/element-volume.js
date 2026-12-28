/** Can this browser set how loud an element plays? An iPhone can't: it takes the number, reads it back as written, and puts
 *  the old one back in a later task (HTMLMediaElement::setVolume in WebKit). So the look comes later, once, on an element of
 *  its own. Never write a volume where this isn't true: a 0 written while a voice starts keeps it silent for good
 *  (https://bugs.webkit.org/show_bug.cgi?id=335012). `muted` works everywhere. */
let works = null;   // null until looked: then nobody is heard yet
export const volumeWorks = () => works;
export function lookAtVolume(ms = 250) {
  works = null;
  const a = new Audio();
  a.volume = 0.5;
  return new Promise((done) => setTimeout(() => done(works = a.volume === 0.5), ms));
}
if (typeof Audio === 'function') void lookAtVolume();

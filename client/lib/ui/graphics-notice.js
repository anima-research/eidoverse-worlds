/** The "graphics simplified" chip's content, or null when there is nothing to say.
 *  budget: realize/shaderbudget.js shaderBudgetState(); skyMsg: the sky's own latest message, or null; dismissed: the
 *  topics the viewer chose "don't show again" for ('sky', 'shader-limit'); owner: whether the viewer owns the world.
 *  Each line shows unless its own topic is dismissed. dismissAs lists the topics the chip's "don't show again" covers. */
export function graphicsNotice({ budget: b, skyMsg = null, dismissed = new Set(), owner = false }) {
  const skyNews = !dismissed.has('sky'), limitNews = !dismissed.has('shader-limit');
  const plain = b && limitNews ? b.refused - b.sky : 0, raised = limitNews && !!b && b.worldKB != null && b.worldKB > b.defaultKB;
  const sky = !skyNews ? null : skyMsg ?? (b?.sky ? (b.source === 'param' ? `The sky is drawn more simply on this visit. Its shader is over this page's WebGL limit of ${b.skyKB} KB per shader. This page set that limit with ?shaderkb.`
    : b.skyKB < b.defaultKB ? `The sky is drawn more simply on this visit. Its shader is over this world's WebGL limit of ${b.skyKB} KB per shader.`
    : `The sky is drawn more simply on this visit. The engine's own sky shader is over the WebGL limit of ${b.skyKB} KB per shader.`) : null);
  if (!sky && !plain && !raised) return null;
  const lines = [sky];
  if (plain) lines.push(`${plain === 1 ? 'One shader here is' : `${plain} shaders here are`} too big for ${b.source === 'param' ? 'this page\'s' : 'this world\'s'} WebGL limit of ${b.plainKB} KB per shader, so the things that use ${plain === 1 ? 'it' : 'them'} are drawn more simply. WebGPU has no such limit.`);
  if (raised) lines.push(`This world's owner raised its shader limit to ${b.worldKB} KB (the default is ${b.defaultKB} KB). On WebGL, a large shader can still pause this browser while it compiles.`
    + (b.source === 'safe' ? ` This visit uses ${b.defaultKB} KB instead, because the last graphics reset happened while a large shader was compiling.` : ''));
  if (plain && b.source === 'param') lines.push('This page sets its own shader limit with ?shaderkb, which overrides the world\'s.');
  else if (plain && owner) lines.push('A smaller shader fits. You can raise the limit in World Settings › World › Capacity; it applies after a reload, and a larger shader can freeze WebGL visitors\' browsers while it compiles.');
  const label = plain ? 'graphics simplified' : sky ? 'sky simplified' : 'shader limit raised';
  return { label, title: label[0].toUpperCase() + label.slice(1), body: lines.filter(Boolean).join(' '),
    dismissAs: [...(sky ? ['sky'] : []), ...(plain || raised ? ['shader-limit'] : [])] };
}

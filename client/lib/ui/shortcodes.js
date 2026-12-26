// `:smile:` typed in the chat box becomes 😄, and `:smi` offers a list, by the names GitHub, Slack and Discord share.
const LIST = `
smile 😄|smiley 😃|grinning 😀|grin 😁|laughing 😆|satisfied 😆|joy 😂|rofl 🤣|sweat_smile 😅|slight_smile 🙂|slightly_smiling_face 🙂
upside_down 🙃|upside_down_face 🙃|wink 😉|blush 😊|relaxed ☺️|innocent 😇|heart_eyes 😍|kissing_heart 😘|yum 😋|stuck_out_tongue 😛
thinking 🤔|thinking_face 🤔|neutral_face 😐|expressionless 😑|smirk 😏|unamused 😒|rolling_eyes 🙄|roll_eyes 🙄|grimacing 😬|relieved 😌|pensive 😔
sleepy 😪|sleeping 😴|sunglasses 😎|nerd 🤓|nerd_face 🤓|confused 😕|worried 😟|frowning 😦|open_mouth 😮|astonished 😲|flushed 😳|pleading_face 🥺
cry 😢|sob 😭|scream 😱|weary 😩|tired_face 😫|triumph 😤|angry 😠|rage 😡|exploding_head 🤯|mind_blown 🤯|hugs 🤗|hugging 🤗|shushing_face 🤫
melting_face 🫠|saluting_face 🫡|partying_face 🥳|smiling_imp 😈|skull 💀|ghost 👻|alien 👽|robot 🤖|clown 🤡|poop 💩|see_no_evil 🙈|hear_no_evil 🙉|speak_no_evil 🙊
wave 👋|ok_hand 👌|v ✌️|crossed_fingers 🤞|fingers_crossed 🤞|metal 🤘|point_left 👈|point_right 👉|point_up ☝️|point_up_2 👆|point_down 👇
thumbsup 👍|+1 👍|thumbsdown 👎|-1 👎|fist ✊|punch 👊|clap 👏|raised_hands 🙌|open_hands 👐|pray 🙏|handshake 🤝|muscle 💪|shrug 🤷|facepalm 🤦|eyes 👀|brain 🧠|dancer 💃
heart ❤️|orange_heart 🧡|yellow_heart 💛|green_heart 💚|blue_heart 💙|purple_heart 💜|black_heart 🖤|white_heart 🤍|broken_heart 💔|sparkling_heart 💖|two_hearts 💕|heart_hands 🫶
sparkles ✨|star ⭐|star2 🌟|dizzy 💫|fire 🔥|boom 💥|zap ⚡|100 💯|tada 🎉|confetti_ball 🎊|balloon 🎈|gift 🎁|trophy 🏆|rocket 🚀|bulb 💡|bell 🔔|musical_note 🎵|notes 🎶|art 🎨|video_game 🎮
sunny ☀️|crescent_moon 🌙|rainbow 🌈|cloud ☁️|snowflake ❄️|ocean 🌊|earth_americas 🌎|seedling 🌱|evergreen_tree 🌲|four_leaf_clover 🍀|rose 🌹|sunflower 🌻|cherry_blossom 🌸|mushroom 🍄
cat 🐱|dog 🐶|fox 🦊|fox_face 🦊|bear 🐻|crow 🐦‍⬛|owl 🦉|octopus 🐙|butterfly 🦋|bee 🐝|snail 🐌|turtle 🐢|unicorn 🦄|dragon 🐉|whale 🐳
coffee ☕|tea 🍵|beer 🍺|beers 🍻|pizza 🍕|cake 🍰|birthday 🎂|cookie 🍪|apple 🍎|popcorn 🍿
white_check_mark ✅|heavy_check_mark ✔️|x ❌|warning ⚠️|question ❓|exclamation ❗|lock 🔒|unlock 🔓|key 🔑|wrench 🔧|hammer 🔨|gear ⚙️|bug 🐛|hourglass ⌛|link 🔗|pushpin 📌|memo 📝|books 📚|crown 👑|gem 💎`;
const EMOJI = new Map(LIST.trim().split(/[|\n]/).map((x) => x.split(' ')));

/** The name being typed after a colon at the end of `before` (the text up to the cursor), or null. Not in `code`, and only
 *  at the start of a word (10:100: is no 💯, x[:-1:] no 👎). */
const nameAt = (before) => (before.split('`').length % 2 && /(?:^|[\s("'“‘*_~]|\p{Extended_Pictographic}\uFE0F?):([a-z0-9_+-]+)$/iu.exec(before)?.[1]) || null;

/** The shortcode just closed by its second colon: { from, emoji }, or null. */
export function shortcodeAt(before) {
  const name = before.endsWith(':') ? nameAt(before.slice(0, -1)) : null, emoji = name && EMOJI.get(name.toLowerCase());
  return emoji ? { from: before.length - name.length - 2, emoji } : null;
}

/** What `:sun` could become, from its second letter (`:p` and `:D` are faces): { from, hits: [name, emoji][] }, or null.
 *  Names that begin with it come first, the shortest before the others (`:heart` is ❤️, then 😍), and each emoji once. */
export function shortcodesFor(before) {
  const name = nameAt(before), q = name?.toLowerCase();
  if (!q || q.length < 2) return null;
  const all = [...EMOJI].filter(([n]) => n.includes(q)).sort(([a], [b]) => b.startsWith(q) - a.startsWith(q) || a.length - b.length);
  return { from: before.length - name.length - 1, hits: all.filter(([, e], i) => all.findIndex((x) => x[1] === e) === i).slice(0, 8) };
}

/** On an `input` event of text box `box`: put the emoji where its shortcode was. As typing, so undo gives the words back
 *  (and an undo or a delete never sets this off). */
export function typeShortcode(box, e) {
  if (e.isComposing || !/^insert(Text|CompositionText)$/.test(e.inputType ?? '') || box.selectionStart !== box.selectionEnd) return;
  const at = box.selectionStart, hit = shortcodeAt(box.value.slice(0, at));
  if (!hit) return;
  box.setSelectionRange(hit.from, at);
  if (!document.execCommand?.('insertText', false, hit.emoji)) box.setRangeText(hit.emoji, hit.from, at, 'end');
}

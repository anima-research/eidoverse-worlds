# Gamepad controls

Click inside the world, press a controller button, then release buttons and
center the sticks. The browser must report `mapping: "standard"`; unmapped
devices are ignored. The first available standard controller keeps control
until it disconnects.

| Action | Xbox / PlayStation | Keyboard / mouse |
| --- | --- | --- |
| Move | Left stick | WASD / arrows |
| Look | Right stick | Drag / mouselook |
| Jump | A / Cross | Space |
| Use nearby object | X / Square | E |
| Cancel posture, photo mode, or pointer lock | B / Circle | Escape (after the editor declines it — see below) |
| Run | Left stick click | Shift |

Movement is analog and camera-relative. Both sticks have a 0.18 radial dead
zone with the remaining range rescaled to full travel. Right-stick look uses
2.4 radians/second horizontally and 1.9 vertically, independent of frame rate.
Use and cancel fire on press edges. Prompts follow the active input device.
Walking gets up from a ragdoll or dismounts a seat at the same 0.08 threshold
the walk controller uses, so a stick resting outside the dead zone does not tip
you off a swing. Getting up is an edge, not a level: after a knock-down or a
grab the input must pass through neutral before it counts, so being shoved
while holding a key leaves you on the ground until you press again.
Keyboard flight and photo-camera translation retain their existing controls.

Blur, hidden pages, disconnection, and leaving the page clear input. Chat,
editable controls, and modal focus suppress gameplay. After returning or
reconnecting, release buttons and center sticks before playing again.

The controller legend flashes once, the first time a pad takes over in a
session, not on every switch back from the mouse.

## Escape is a chain; B / Circle is not

Escape is shared with the editor, so one press does one thing. The build layer
gets it first and dismisses the most transient state it has — an armed drag,
an escape hook (gizmo / grip editor), the structure tool, an armed socket
placement, a ghost, a socket selection, a thing selection, then edit mode
itself. Only a press with none of those left reaches `cancel`, which leaves
photo mode first and stands you up on the next press. Deselecting an object
while seated does not also stand you up.

B / Circle has no editor chain: it reaches `cancel` directly from the pad poll
and never enters the keyboard path, so it stands you up even mid-edit.

Escape under pointer lock is the browser's, not ours. Chromium consumes it to
exit the lock and never delivers the key to the page, so mouselook + Escape
frees the cursor and does not cancel a posture; press it again once unlocked,
or use B / Circle.

## Using things

X / Square is the same act as E: it uses the nearest thing in reach that offers
an action, through the world's use prompt (`client/lib/ui/use-prompt.js`), which
also shows the hint-bar line and follows the active input device (`E`,
`X / □`). It sends the existing `use {id, action}` verb, so rights, reactions
and scripts still own the effects. A climb route takes E first (marking the
press `worldHandled`), and the use prompt stands aside for a claimed press.

B / Circle and an unclaimed Escape stand you up from a seat through
`dismountMe('menu')`. On a script-only seat, pressing `B / ○` twice (or
pressing `X` again / holding `X` on keyboard) forces a get-up, and the seat
hint follows the active device.

## Browser requirements and verification

Use HTTPS or trustworthy loopback HTTP for local testing. A focused page may
not see an already-connected device until a physical button is pressed.
Cross-origin iframes need `gamepad` delegation in their `allow` attribute;
any ancestor Permissions Policy must permit it too. Missing or denied Gamepad
API access leaves keyboard and touch operational.

- [Gamepad API](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API)
- [Gamepad Permissions Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/gamepad)

Run `bun run test input escape-priority colliders`. They cover normalization,
edge triggering, discovery/reconnection neutral guards, focus suppression,
disconnect clearing, denied API fallback, the movement threshold and neutral
latch guarding knock-downs and seats, device-aware script-only seat hints,
the Escape chain, the once-per-session pad legend, and E / X / □ sharing one
use path.

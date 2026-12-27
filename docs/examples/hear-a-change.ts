// Hear when something changes in a world: this prints a lamp's colour each time anybody changes its light.
// Nothing is asked twice; the server says when. Run it from the checkout, where bun reads JOIN_TOKEN from .env:
//   bun docs/examples/hear-a-change.ts home "hearth lamp" [ws://127.0.0.1:8940/ws]
import { helloOf } from "../../shared/protocol/hello.js";

const [world, label, url = "ws://127.0.0.1:8940/ws"] = process.argv.slice(2);
const changed = (light: any) => console.log(`${label}: #${light.color.toString(16).padStart(6, "0")}`);   // your own lamp goes here

function listen() {
  let lamp: string | undefined;
  const ws = new WebSocket(url);
  ws.onopen = () => ws.send(JSON.stringify({ type: "join", world, spectate: true, replica: true, token: process.env.JOIN_TOKEN, hello: helloOf() }));
  ws.onclose = () => setTimeout(listen, 5000);
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
    if (m.type === "error" || m.type === "refused") console.error(m.error ?? m);
    if (m.type === "snapshot") {
      lamp = Object.keys(m.state).find((id) => m.state[id].c.label?.v === label);
      if (lamp) changed(m.state[lamp].c.light.v); else console.error(`nothing here is labelled "${label}"`);
    }
    if (m.type === "log") for (const e of m.entries) if (e.kind === "change")
      for (const op of e.op === "batch" ? e.body.ops : [{ op: e.op, ...e.body }])
        if (op.op === "set" && op.id === lamp && op.comp === "light") changed(op.value);
  };
}
listen();

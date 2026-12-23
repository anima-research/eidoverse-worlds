const MARKUP = /[<>"]/g;
const LOOKALIKE: Record<string, string> = { "<": "\u2039", ">": "\u203A", '"': "\u2033" };

export function checkDisplayName(name: string, { typed }: { typed: boolean }): { name: string; refused?: string } {
  if (!/[<>"]/.test(name)) return { name };
  if (!typed) return { name: name.replace(MARKUP, (ch) => LOOKALIKE[ch]) };
  return { name, refused: `that name has < > or " in it — those can't be part of a name here; pick one without them` };
}

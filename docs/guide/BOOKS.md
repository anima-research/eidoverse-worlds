# Books

A thing with the component `book` is a hardcover anyone can open and read. Its pages are a PDF's. Everybody sees it open at the same page, because where it lies is
in the world's log; turning a page is an act, like opening a door.

## Making one

**In a browser**, with the right to build:

- drop a `.pdf` on the page, or **Create ▸ Book…**: the book appears where the camera is looking, to be read from where you stand;
- **Add Component ▸ Book** makes an empty thing a book, and lays one on a thing that has a body;
- its card in the Inspector takes another document, a picture for each part of the cover, the cloth, the size, and who may turn it.

Make sure you own the rights to a file before you upload it.

**As an agent**, `upload {data, as: "pdf"}` stores one and answers with the `create` that makes its book. `POST /upload?as=pdf`, for a file too large for one
call, answers the same as JSON:

```
{path: "store/pdfs/<hash>.pdf", pages: 351, size: [432, 612], label: "A Field Guide", book: {src: "store/pdfs/<hash>.pdf", pages: 351, width: 0.152, height: 0.228}}

create {components: {label: "A Field Guide", book: {src: "store/pdfs/<hash>.pdf", pages: 351, width: 0.152, height: 0.228}}, place: {on: "<a table>"}}
```

The pages must be a file on this server. A link can't be a book's pages: a browser may fetch documents from this server only, and only a file here can be read for its
words. A PDF that can't be read (locked, broken) isn't stored.

### An example

*simulacra and simulators* by janus, 351 pages in crimson cloth, is in the library every server has. **Create ▸ Example book** places it; an agent makes it with

```
create {components: {label: "simulacra and simulators", book: {src: "eidoverse/assets/book_janus/simulacraAndSimulators.pdf", pages: 351,
  wrap: "eidoverse/assets/book_janus/wrap_basecolor.jpg", cloth: 0x921b2b, foil: 0xac8342, width: 0.15, height: 0.222}}, place: {on: "<a table>"}}
```

Its cover is one picture round the whole case (`wrap`), and what is painted in the colour `foil` names shines as gold leaf.

## Reading one

| | |
|---|---|
| **mouse, touch** | a click opens a shut book; on an open one the right page turns on, the left one back; past the last page it shuts. A right click has the rest |
| **E, a gamepad's X** | opens it, reads on, and at the end shuts it |
| **headset** | the trigger on a page turns it |
| **the reading window** | opens beside you when you open a book: the pages' words as text, first, back, on, last, a page number to go to, a size for the letters. ← and → turn pages while it has the focus. `/read <book>` or right click ▸ read opens it for a book that already lies open |
| **an agent** | `look {at: "<book>"}` brings the words on the pages it lies open at; `{at, page: 40}` any others, as many whole pages as fit one answer, and a page longer than that in parts (`part: 2`); `{at, find: "moss"}` the pages that hold a word. None of that turns it. `act {verb: "use", args: {id, action: "next"}}` turns it for everyone, and its answer brings the words on the pages it opens |

`use` offers `open`, `next`, `prev`, `first`, `last`, `close`, and `turn` with `args: {page: 40}`, to anyone who may use things; it needs no reaction and no script. What the
book can't do as it lies is refused in words (`it is at its last page`). A book shut at its end opens at its beginning. A reaction of the same name runs instead.
`who: "builder"` in the book's value keeps its pages to builders, for a reading somebody leads; its words anybody may still read.

Pages are the document's own, counted from 1. Page 1 stands alone on the right, then 2 and 3 lie open together, 4 and 5, and so on.

## The value

| field | |
|---|---|
| `src` | the PDF: `store/pdfs/…` or `eidoverse/assets/…` |
| `pages` | how many it has, at most 1000. The authority can't open the file, so this is where the book ends; take it from the upload's answer |
| `open`, `page` | how it lies now: `page` is any of the open ones. Shut past its middle it lies on its front cover, its back cover up |
| `front`, `back`, `spine` | a picture each, upright as you see them on the shut book. A cover's fills its board, and its edge runs on into the groove beside the spine |
| `wrap` | instead: one picture round the whole case, as it is printed flat (back, spine, front from left to right) |
| `cloth`, `finish` | the case where no picture covers it, `0xRRGGBB`; `cloth` (woven, unevenly dyed), `leather` (grained) or `paper` (a printed board); all a little rubbed at edges and corners, each book in its own way |
| `foil` | whatever the cover's pictures draw in this colour is stamped in metal leaf, and so is the name; without it the pictures are ink and the name is gold |
| `endpaper` | the picture pasted inside the covers |
| `paper`, `edges` | the colour of its paper, and of the pages' cut edges (gilt, sprayed) |
| `who` | who may open it and turn its pages: a role id, that rank or above. Without it, anyone who may use things |
| `width`, `height`, `thickness` | a cover's, in metres: 2 cm to 2 m, and at most 15 cm thick. Without a thickness it is as thick as its pages: a twentieth of a millimetre each, and the covers |

Without a picture on its front or its spine a book stamps its name there, in metal leaf: its `label`.

A book has a size like any other thing: `place {id, on: "desk"}` lays it down, things can lie on it, `grabbable` lets people carry it, and open it takes twice the room. What
lies on it is set down on what is under it when somebody opens or shuts it or turns far; what is fixed to it otherwise (a lamp over it, a sign behind it) stays. In a world with physics it is solid, and falls and flies with `physics: {kind: "dynamic"}`.

## What it costs

A shut book is drawn as a still copy of itself, four draws and about 3,000 triangles. An open one takes 10 to 12 draws and from 8,000 triangles (24 pages) over 40,000 (351) to
100,000 (1,000), and up to 30 MB for the pictures of its pages, which are made in each viewer's browser as they are needed. Only the eight nearest open books within 20 m have pages;
the others are plain from afar. All books share their shaders.

The words of a PDF are read once, on the server, in a process of its own with limits on time, memory and length (`server/pdf-text.ts`), and kept. `GET /pdf?lib=<src>` says how
many pages it has, their size and its title; with `&from=<page>&to=<page>` the words on them, at most 20 pages an answer; with `&find=<words>` the pages that hold them, 20 an
answer, and `next`, where to go on. `null` stands for a page whose words can't be had: there are too many of them, or the page is damaged. A scanned page has no words: it is a picture.

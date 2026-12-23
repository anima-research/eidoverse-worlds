# The book rig: how it lies and turns

Rationale behind `client/lib/realize/book-rig.js` (the case, the sheets), `client/lib/realize/book-cover.js` (what it is made of) and
`client/lib/realize/books.js` (when it is drawn). The numbers were measured on books of 24, 200, 351 and 1,000 pages.

## Every sheet is there

A block of paper that is one box can't be opened anywhere. So every leaf is a sheet of its own, up to 502 of them. A sheet is worked out in the plane across the spine:
it is the place of its fold and a heading at every length along the paper, and since paper doesn't stretch that is all of it. Whatever poses a sheet writes one row of
samples (x, y, heading, light) into a float texture, and the vertex stage reads its row. Posing 502 sheets takes 1 to 5 ms of script and one texture upload; the draws are
instanced.

## A page in the air

A sheet in the air is a blend, at each length along it, between where it lies in the pile it leaves and where it will lie in the pile it comes to: not of points, which
would shorten the paper, but of headings, added up from the fold. The blend grows with time at every point of the sheet, and that is what keeps it, and a bundle of
sheets, from cutting through anything: neighbours start in order, end in order and never overtake. Its shape is what a hand does: the outer edge lifts first while the paper
at the fold still lies; then the part at the fold lies down and the outer edge follows. Solving each flying sheet alone on a virtual plane, as an earlier rig did, left it
on the wrong side of its neighbour at nearly every opening. `test/client/book-rig-test.ts` BR5 holds this, and BR10 the long skips: a bundle comes down on a wrapped pile sheet
over sheet, and where such an offset would run back over itself round a tight bend, the sheet cuts the corner.

A thick bundle doesn't go over as single sheets. Four hundred of them, each a little behind the one above, stood less than a millimetre apart: finer than the lines of a
picture, so that the fan broke up into a pattern of dots. Paper clings, and so do these: a few sheets at a time move as one, more of them in the middle of the bundle,
some forty clumps in all, at uneven distances. Inside a clump the sheets stand up to three slots apart, as their folds do, so the cut edges of each grow until they meet
(BR19), measured in every pose, since no formula held at every opening. The edge of a sheet that goes alone is a tenth of a millimetre of paper with light coming through
it: it is shaded like the face beside it that one sees, not as a surface of its own, which was a dashed dark line.

A page is blank paper until its own picture is there. It used to keep the picture its mesh wore last, which showed another page's words whenever a document was slow.

## The spine

The case is one strip bent by bones: board, joint, spine, joint, board. The block is not glued to it: open, its own spine lifts off the case and arches (the hollow back), held
by a cloth over the joints (the mull). In the shut round and near its ends the folds ride the lining of the case, off it by a clearance. At each joint the lining mostly dents
in, and the fold line runs straight across the dent, since folds inside it crossed its walls while a cover swung. In other poses the lining bulges there; then the folds go over
the bulge. Left on the straight line they stood up to 1.3 mm behind the lining, which showed as a crack in the gutter near the first and the last pages (BR6).

A pile on a board that is propped up (the front cover of a thick book opened near its start) can't lie flat: it is pulled taut over the board's edge, each sheet over the
one below. Each such string is a convex hull, so it is worked out for some of the sheets, close together at the inside, where each lies in a wider bend than the last, and
further and further apart outwards; the others lie in their share between two of those: 2 to 5 ms a frame where every sheet for itself took 43. Which side of the board
the pile is on is the board's to say. Guessed from the string's own shape it was wrong for some books, whose pages then opened on the outside of the cover (BR8).

Neighbours in a pile must lie nearly alike, or light falls between them: whatever decides how a sheet gets from its fold onto its plane (how steeply it leaves, how wide
it curls) has to change gradually from one sheet to the next. Two rules didn't. One sent a sheet off at 45 degrees as soon as its curl would have been too wide, and the
spine's direction was read between two folds, though it has corners at its shoulders. Either opened slits of a millimetre in the block. Now the curl is held at its widest
first and a straight stretch begins at nothing, and the spine's direction is taken over a millimetre and a half (BR15).

What holds between neighbours holds between frames. While a page goes over, the props of both boards change a little, and whatever the piles beside it are worked out with
must follow gradually, or the pages one is reading tremble. Three things switched. The first sheet of a wrapped pile leaves its fold on an arc unless the fold lies too
deep in the pile for one: rounding decided it, in every second frame at some openings, and now the arc fades with the depth. A pile went over to lying taut at one angle
of its board; now each does over a degree of it. And a pile swells from paper's thickness at the folds to a full slot three millimetres on: that padding was laid at the
corners the sheet below happened to have, so that it was there in one frame and gone in the next, two millimetres at the two hundredth sheet; now it is laid at fixed
marks (BR17).

A pile rises with the cover when a shut book opens at a bookmark, and drops off a cover that shuts. On a cover that still stands up it lies as in the shut book, not taut; it goes
from the one to the other in the middle third of the swing, or the paper would jump by millimetres in the first frame.

Shut past its middle the book lies on its front cover, which rests where the open book had it: elsewhere for every page. `bookBox` says so, a still copy remembers for which
opening it was taken, and opened at another page the book travels while the cover swings (BR13).

## Closed sides, one top face

The cut edges are walls as high as a sheet's slot, not its thickness: gaps of a tenth of a millimetre between 500 sheets shimmer from any distance. A sheet's faces are only
drawn for the open pages and for what is in the air; the faces of the next sheets in the pile stuck out by a hair and drew bright lines along the edge.

The folds lie further apart along the spine than paper is thick, which left a slit between any two open pages, with the light cloth of the spine shining through it as a
dotted line down the whole gutter. Each face of a sheet now ends in a foot that goes a little over half way to the fold beside it, wherever that is (BR18). For the same
reason the sheets of a pile part a little near the fold, up to two tenths of a millimetre in a thin book, and one saw into the dark block there: the cut edge of each
reaches up to the sheet above it (BR20).

## Light in the gutter

A page is dimmed by how much of the sky its points see past the sheets around it, worked out in the same plane. Without it the gutter glows, and a page coming down has no
weight.

## What it is made of

Cloth and leather are computed, one small tile each, laid over the case in metres so that threads keep their size on every book. Metal leaf goes into the alpha of the cover's
picture: where the name is stamped, and, if the book names a `foil`, wherever its pictures draw in that colour. Pictures are never searched for gold unasked: skin, sand and oak are
near it. A good third of the leaf scatters light like paint, because a true mirror turns black under a dark horizon.

Cut edges show single leaves from close by. Further off a leaf is finer than the picture, and the block would be a white slab: what one sees then in a real one are its gatherings of
sixteen leaves, each cut and pressed a little differently, so they have tones and seams of their own.

A cover's picture fills its board and no more. Its edge is drawn out into the groove, because a frame round the picture would be bent there.

### Why a cover looks like cloth

A cover of one colour with a woven normal map looks like cloth from a hand's breadth away and like plastic from a step: the relief averages out in the smaller mip levels,
and an even colour is what is left. Real book cloth is uneven in its colour, and that carries. Measured on a good hand-made cover, its brightness still varies by 12 %
over squares of 0.6 mm, 4 % over 2.5 mm and 1.4 % over a centimetre; a computed weave had nothing left at 0.6 mm. A photograph of cloth (ambientCG Fabric039, CC0) has
almost the same figures, so every cloth cover is dyed by it: lighter threads, which took less dye, are also a little greyer, and thick ones stand up in the relief too.
The computed weave stays for the look from close by, its threads wandering a little, or it would be a grid.

A cover knows where on the case each of its points lies, in metres (`cloth`), and how large the case is (`span`). So it is rubbed where hands and shelves rub it: along
the edges, most at the corners and the ends of the spine, and on the ridge where a board ends at the joint; the tops of the threads and of the grain first. Dark cloth is
rubbed pale and light cloth soiled, leather shows its warm inside, a printed board its core. `seed`, a number from the thing's own id, shifts the photograph and
the clouds: no two books are alike, and each looks the same to everyone.

Metal leaf is pressed in. Its picture is read at four points around each pixel: their differences are the slope of the rim, their mean, against the point itself, tells
just inside the rim from just outside it. The shade lies inside; laid round a letter it made the letter look raised. Leaf crinkles, and it holds on what stands up, so the
weave shows through as fine gaps, more of them here than there, and its gloss is as uneven as its tone. An even mask with one roughness, whatever its metalness, looks
like yellow paint.

## One shader for all books

three compiles one program per node graph and tells graphs apart by their node objects. So each kind of surface has one graph, and what belongs to one book (its sheets, its cover, its
colours) is looked up on the mesh being drawn: on the mesh, not on the material, because the shadow pass draws a mesh with a material of its own. The wrap that takes a material into
the world's weather (`client/lib/render/materials.js`) makes new nodes each time, so `books.js` wraps each kind once and hands the nodes on. On a software driver the first book of a
room compiled in 31 s, the second in 9 s, the third in 3 s.

## Still copies

A shut book is drawn as a still copy, taken from the rig as it lies, so nothing jumps when one takes the other's place: 3,000 triangles in three draws and the shade under it. An open book is ten
to twelve draws and, by its pages and where it is open, 8,000 to 10,000 triangles (24 pages), 18,000 to 26,000 (200), 26,000 to 41,000 (351) or 63,000 to 103,000 (1,000). Building
a rig takes 20 to 50 ms, which is why the nearest shut books have theirs before anyone touches them. Any other gets one when it is opened, and swings open a moment later.

The pictures weigh more than the paper: 7 MB for a cover seen from close by, 9 MB for an opening's two pages. So only the twelve nearest covers are fine, an open book holds three
openings, and the eight nearest open books have pages at all.

Boxes, rays and the collider meet two plain boxes (`bookBox` in `shared/book.js`), since the sheets are not where their geometry says. The authority can't pose a rig, so
these boxes, and how high things stand on either half (`bookTops`), are formulas fitted to the drawn book, in plain arithmetic that every reader of the log repeats bit
for bit. BR16 compares them: whoever changes how the case lies fits them again.

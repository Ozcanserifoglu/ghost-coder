# Ghost skins

A skin is a `.txt` file: Ghost's colours plus an optional pixel accessory (a hat, glasses, …) that moves with
him. Put your own skins in `~/.ghost-coder/skins/` (this folder); they show up in Ghost Coder's settings within a
second or two, in Visual Studio Code and Visual Studio alike. The file name is the skin's id; a file with the same
name as a built-in skin replaces it.

```
---
name: Top hat
body: #ececf1
k: #27272a
r: #dc2626
---
.....kkkkkk.....
.....kkkkkk.....
.....kkkkkk.....
.....rrrrrr.....
...kkkkkkkkkk...
```

Front matter, between the two `---` lines (lines starting with `//` are comments):

| Key | Meaning |
|---|---|
| `name` | Shown on the card (required). |
| `body`, `shade`, `eyes`, `mouth` | Optional colours of Ghost himself, like `#d77757`. |
| any single letter | The colour of that letter in the art below. |
| `top` | Which of Ghost's rows the art's first row goes on (0 is the top of his head, his eyes are on rows 5 and 6). Without it, the art's last row sits on top of his head. At least -5. |

The art is at most 16 pixels wide (as Ghost) and 10 rows high; `.` is empty. Ghost himself, `#` body, `o` eyes,
`c` mouth:

```
 0 .....######.....
 1 ...##########...
 2 ..############..
 3 .##############.
 4 .##############.
 5 .###oo####oo###.
 6 .###oo####oo###.
 7 .##############.
 8 .######cc######.
 9 .##############.
   …
```

If a file has a mistake, its card in the settings says what is wrong.

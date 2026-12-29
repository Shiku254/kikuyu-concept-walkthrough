# Kivuli Orchard walkthrough

A first-person 3D walkthrough of a small two-bedroom home and its hillside garden in Gikambura, Kikuyu, Kenya. It runs in the browser with three.js. The project is a visualization study, not a planned development.

## Run it

Browsers block 3D data opened straight from a folder, so double-clicking `index.html` won't work. Start a small local server in this folder:

```
python3 -m http.server 8080
```

Then open http://localhost:8080. There is nothing to install or build.

## Controls

| Action | Keyboard and mouse | Touch |
| --- | --- | --- |
| Walk | W A S D or arrow keys | Left thumb |
| Look | Drag | Right thumb |
| Open a door when near it | E, or click | Tap |
| Day or evening | N, or the Evening button | Evening button |
| Lamps on or off | L, or the Lights button | Lights button |
| Show speed | F | |

## Files

- `index.html`: the page and its buttons
- `main.js`: the walkthrough code
- `vendor.js`: three.js and three-mesh-bvh, bundled
- `data/`: the model, plants, textures and baked lighting

## Credits

See `THIRD_PARTY_NOTICES.md`.

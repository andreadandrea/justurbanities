# tools/pixelart

Strumenti **offline** (non fanno parte del bundle del gioco) per ricreare in pixel art i personaggi e le ambientazioni
dalle reference sheet, animarli e valutare un mondo pixel-art 3D. Studio di fattibilità: `docs/PIXEL_ART_3D_FEASIBILITY.md`.

## Personaggi → sprite pixel art (solo numpy + Pillow)

```bash
python3 tools/pixelart/pixelart.py characters --id samir --out /tmp/pixel      # scrive /tmp/pixel/samir/char_samir_*.png (28 frame 64x64)
python3 tools/pixelart/pixelart.py characters --id ben --out /tmp/pixel          # box/tagli per-personaggio in DEFAULT_BOXES / CUTS
python3 tools/pixelart/pixelart.py scene --src <sheet.jpeg> --box x0,y0,x1,y1 --out scene.png --width 160 --colors 28
```

Pipeline: maschera della carta → chiusura/riempimento mirato (le tasche larghe sì, il varco tra le gambe no) →
split delle 4-5 viste del TURNAROUND per valli di colonna (relativo, filtro "striscia foto" per riempimento > 0.85,
componenti staccate scartate) → downscale BOX premoltiplicato a 48 px → palette condivisa k-means in OKLab (24 colori,
pesata sulla crominanza) → contorno 1 px → ancora bottom-center su 64×64 → animazione procedurale.
Nomi: `char_<id>_<idle|walk>_<down|left|right|up>_<nn>.png` (come `animations.json`). Non tocca mai `src/` o `public/`.

## Atlante + diorama 3D (three.js 0.160, prototipo)

```bash
python3 tools/pixelart/make_atlas.py --frames /tmp/pixel --out /tmp/web samir ben anna maya tom zoe luca siobhan
cp tools/pixelart/diorama3d/{index.html,diorama.js} /tmp/web && (cd /tmp/web && python3 -m http.server)   # viewer interattivo
node tools/pixelart/diorama3d/bench.mjs /tmp/web      # benchmark headless (richiede three, esbuild, playwright-core in ../node_modules)
```

Il benchmark headless usa SwiftShader (rasterizzatore CPU): i tempi assoluti **non** sono quelli di un dispositivo reale;
draw call, triangoli, memoria e la scalatura con i pixel sì.

Per aggiornare gli sprite del gioco: genera in una cartella temporanea e copia `char_*.png` in
`public/assets/characters/<id>/pixel/` (poi `npm test` verifica che copra tutti i frame di `animations.json`).

# Pixel art: pipeline, animazione e fattibilità di un mondo 3D

Stato: studio + prototipi (nessuna modifica a `src/` o a `public/`). Strumenti in `tools/pixelart/`, campioni in
`docs/pixelart-pilot/`. Data dei test: 2026-12-12.

## 1. Riassunto

| Domanda | Risposta breve |
| --- | --- |
| Si possono ricreare in pixel art i personaggi dalle reference sheet? | **Sì, in modo automatico**: tutti i 22 personaggi con una sheet producono 20 frame 64×64 ciascuno, ~25 KB per personaggio. Qualità "buona bozza", non "finale": volti poco leggibili a 48 px, 3 viste di schiena da correggere. |
| E le ambientazioni? | Sì per i fondali illustrati (`scene`): palette ridotta + dither Bayer. Funziona come base da rifinire a mano; non genera tile ripetibili. |
| Animazione? | Idle (respiro) e camminata a 4 frame per 4 direzioni, **procedurali** (rimbalzo, alzata del piede, "forbice" laterale). Leggibili a 8 fps ma approssimate: un vero ciclo di camminata va ridisegnato. |
| Mondo pixel art in 3D? | **Fattibile e leggero**: prototipo three.js con 4 draw call e ~1,9k triangoli per frame. Il costo vero non è il rendering ma **+123 KB gzip di JS**, il requisito WebGL e il cambio di direzione tecnica (AGENTS.md prescrive Canvas 2D). |
| Raccomandazione | Adottare **subito** la pipeline pixel art per gli asset 2D (peso ~30× inferiore). Il 3D resta una **modalità opzionale, caricata in lazy-load**, da decidere esplicitamente (vedi §6). |

## 2. Riconoscimento e ricostruzione dei personaggi

`tools/pixelart/pixelart.py characters`. Passi (sono ordinati: ogni passo ha corretto un difetto visto nei test):

1. **Maschera**: colore della carta = mediana del quarto più chiaro dei pixel; primo piano = distanza > 46.
2. **Morfologia** (numpy, senza scipy): chiusura 1 px, riempimento delle sole *tasche larghe e piccole* (scarpe
   bianche, felpe chiare), mai quelle alte e strette (il varco tra le gambe restava una striscia bianca), apertura 1 px.
3. **Separazione delle viste** del pannello TURNAROUND (4–5 figure) per valli di colonna con soglia *relativa* (6% del
   massimo): le figure sono a 8–10 px l'una dall'altra e si toccano con sottili ponti (tracolle, gomiti), una soglia
   assoluta le fondeva in un'unica figura.
4. **Filtro "è una figura?"**: scarta le strisce-foto dello sfondo (riempimento ≥ 0,88 contro ≤ 0,81 delle sagome) e le
   macchie staccate (ombre a terra < 3% della figura).
5. **Downscale** BOX premoltiplicato a 48 px (niente aloni color carta), **punch** (saturazione ×1,22, contrasto ×1,12).
6. **Palette condivisa** k-means in OKLab, 24 colori, pesata sulla crominanza (la k-means semplice spende tutti i colori
   su pantaloni e giacca e perde pelle/borsa); seed fisso → output deterministico.
7. Rimozione dei pixel isolati, **contorno 1 px** (#1d1a22), ancora bottom-center su 64×64.

Eccezioni gestite per personaggio: Anna (riquadro diverso), **Ben** (sedia a rotelle, 4 viste che si sovrappongono →
tagli manuali in `CUTS`). Il personaggio `custom` non ha una sheet.

**Risultato** (`docs/pixelart-pilot/characters_front_side_back.png`, `samir/`): silhouette, abiti e accessori
(zaino, borsa, sedia a rotelle) restano riconoscibili. **Limiti noti**: volti molto scuri/poco dettagliati; vista di
schiena sbagliata o doppia per Gwen, Giorgia e Ruben (l'ultima figura del loro pannello non è la schiena);
le viste sono 3/4 solo in teoria: usiamo fronte, profilo, schiena e specchiamo il profilo per "destra".

## 3. Animazione

`walk_cycle()` e `idle_breath()` generano 4 frame camminata + 1 idle per direzione partendo dalla singola posa:
sollevamento alternato del piede e rimbalzo di 1 px (fronte/schiena), taglio della parte bassa a "forbice" (profilo),
respiro dell'idle. Anteprime: `docs/pixelart-pilot/samir_walk.gif`, `ben_walk.gif`.

Naming identico a `animations.json` (`char_<id>_walk_down_01`…), frameRate 8: i frame sono sostituibili senza toccare il
codice di `AnimationManager`. **Onestà**: sono animazioni "da prototipo". Per un ciclo di qualità servono frame
disegnati (o generati con riferimento al seed approvato) e poi passati nella stessa pipeline di normalizzazione.

## 4. Ambientazioni

`tools/pixelart/pixelart.py scene`: ritaglio → downscale a 120–160 px di larghezza → palette k-means 28 colori →
dither Bayer 4×4 → saturazione/contrasto. Anteprima: `docs/pixelart-pilot/scenes.png` (officina di Ben, marciapiede,
scena di Anna). Serve come base: per tile ripetibili va aggiunto il test 3×3 e la riparazione delle giunture
(non fatto), e i fondali vanno suddivisi in layer.

## 5. Mondo pixel art in 3D — prototipo e misure

`tools/pixelart/diorama3d/` (three.js 0.160.0), metodo della skill *pixel-diorama-3d*:

1. scena 3D (geometria statica **unita in una sola mesh**, vertex color, 1 luce direzionale + 1 hemisphere + 2
   PointLight a numero fisso) → render target **W/px × H/px**, filtro NEAREST, DepthTexture;
2. pass di post **a bassa risoluzione**: contorni dalla profondità + palette fissa a 32 colori in OKLab (+ dither opz.);
3. sprite dei personaggi (l'atlante pixel art di §2) come **billboard istanziati, una sola draw call**, con test di
   profondità contro la depth della scena (si nascondono dietro tetti e lampioni);
4. upscale intero NEAREST sul canvas.

Camera ortografica con aggancio al pixel (niente "nuoto" dei pixel nel movimento). Screenshot:
`docs/pixelart-pilot/shot_px3.png`, `shot_px2_dither.png`, `shot_mobile.png`.

### Misure (headless Chrome + SwiftShader, canvas 1280×720, mediana di 40 frame)

> ⚠️ SwiftShader è un rasterizzatore **CPU**: i millisecondi assoluti NON rappresentano un telefono o una GPU. Sono
> affidabili: draw call, triangoli, memoria e **come scala il costo** con pixel e sprite. Misura su dispositivi reali: §7.

| Scenario | RT | ms/frame (SwiftShader) | draw call | triangoli |
| --- | --- | --- | --- | --- |
| **px 3, 8 NPC (default)** | 426×240 | 14,2 | 4 | 1 882 |
| px 1 (nessun downscale) | 1280×720 | 68,7 | 4 | 1 882 |
| px 2 | 640×360 | 24,9 | 4 | 1 882 |
| px 4 | 320×180 | 9,2 | 4 | 1 882 |
| 64 NPC | 426×240 | 14,8 | 4 | 1 994 |
| 256 NPC | 426×240 | 18,5 | 4 | 2 378 |
| 1024 NPC | 426×240 | 27,9 | 4 | 3 914 |
| ombre (BasicShadowMap 1024) | 426×240 | 20,9 | 5 | 3 744 |
| dither Bayer | 426×240 | 17,7 | 4 | 1 882 |
| palette a **risoluzione piena** (variante naive) | — | 88 (≈6× il default) | 2 | 1 864 |
| mobile 390×844, px 2 | 195×422 | 9,4 | 4 | 1 882 |

Confronto con il Canvas 2D di oggi (stesso browser, stesso canvas, `drawImage` di sprite 64×64 ×3 + terreno a rettangoli):
8 sprite 0,6 ms · 64 sprite 2,3 ms · 256 sprite 8,0 ms · 1024 sprite 28,8 ms. Per i pochi NPC del gioco (decine) il
Canvas 2D è **più economico** del 3D; il 3D scala meglio oltre qualche centinaio di sprite (istanziati) ma non serve.

Cosa si legge davvero nei numeri:

- **Il costo segue i pixel**, non i triangoli: px 1→2→3→4 = 69 → 25 → 14 → 9 ms. Il downscale è la leva principale
  (px 3 su 1080p = 640×360 = **9× meno pixel** di quelli nativi).
- **La palette va applicata a bassa risoluzione**: farla a piena risoluzione costa ~6× (loop di 32 colori per pixel).
  È l'errore più facile da fare con questo metodo.
- La geometria è trascurabile: 4 draw call e < 4k triangoli anche con 1024 sprite → il collo di bottiglia è il fill-rate
  (GPU), non la CPU (submit < 0,6 ms in tutti i casi).
- Le ombre costano ~+50% nel nostro caso e un pass in più: tenerle spente o solo sul personaggio-giocatore.
- Heap JS: 6–11 MB. Nessun errore di shader o di console.

### Peso e memoria (calcolo, non misura)

| Voce | Oggi (Canvas 2D, asset attuali) | Pixel art 2D | Pixel art 3D |
| --- | --- | --- | --- |
| Sprite personaggi su disco | 25 PNG per personaggio, ~1,7 MB (Samir; placeholder ritagliati dalle sheet) | 20 PNG × 64×64, **~25 KB** → 22 pers. ≈ 0,56 MB | atlante 1280×1408: ≈ 180 KB PNG (8 pers.: 65 KB) |
| Memoria decodificata per personaggio | 192×192×4 B × 25 ≈ 3,7 MB (con frame 256² reali ≈ 10 MB) | 64×64×4 B × 20 ≈ **0,33 MB** → 22 pers. ≈ 7 MB | atlante GPU 7,2 MB (22 pers., senza mipmap) |
| Render target (1080p, px 3) | — | — | 640×360×4 B × 3 target ≈ 2,8 MB (+ canvas: stesso di oggi) |
| JS aggiuntivo | 0 | 0 | **475 KB min / 123 KB gzip** (three.js tree-shaken: quasi tutto è WebGLRenderer) |
| Requisiti | Canvas 2D | Canvas 2D | WebGL 2, shader con loop su 32 colori |

I ritratti Higgsfield (347 MB sul branch `claude/character-art`) restano un problema a parte: vanno ottimizzati in WebP
prima dell'integrazione, come concordato.

## 6. Raccomandazione e rischi

1. **Fatto (basso rischio):** la pipeline alimenta gli sprite 2D del gioco. Peso ~30× inferiore, stile coerente, nessun
   cambio di architettura. `CanvasRenderer` ora disegna gli sprite pixel art con `imageSmoothingEnabled = false`
   (impostato a ogni disegno, perché `resize()` azzera lo stato del contesto) e a **scala intera ×3**
   (`src/engine/pixelArt.ts`: 64 px × 3 = 192 px, personaggio ≈ 144 px, vicino ai 150 px di prima), con posizione
   arrotondata al pixel. Il flag è `RenderableEntity.pixelArt`, quindi icone e ritratti restano lisci.
2. **3D = decisione di prodotto, non tecnica.** AGENTS.md indica Canvas 2D custom come direzione obbligatoria e vieta i
   "game framework pesanti"; three.js è una libreria, ma è comunque uno scostamento. Se si vuole, farlo come
   **modalità opzionale** (`import()` dinamico, fuori dal precache di default, gestita dai controlli cache offline),
   con **fallback automatico a Canvas 2D** se WebGL2 manca o se un test di frame time all'avvio fallisce.
3. **Rischi del 3D**: sprite non illuminati e non quantizzati con la palette del mondo (stacco di stile); servono 4–8
   viste direzionali (ne abbiamo 4 + specchio); batteria/termica su mobile (usare `render-on-demand` nei dialoghi,
   30 fps nelle scene statiche, pausa su `visibilitychange`); accessibilità invariata se l'UI resta HTML.
4. **Budget proposti** (da verificare su device): ≤ 8 ms di GPU a 60 fps su telefono di fascia media; ≤ 20 draw call;
   ≤ 20k triangoli; RT ≤ 640×360; ≤ 20 MB di texture; JS 3D ≤ 150 KB gzip, lazy.

## 7. Cosa manca / prossimi passi

- **Misurare su dispositivi reali** (telefono fascia bassa/media, tablet, laptop integrato) con DevTools Performance /
  Safari Timelines: frame time, GPU vs CPU, temperatura dopo 5 minuti. Qui non è stato possibile.
- Passare i volti a una rifinitura
  a mano o a un secondo passaggio con 64 px.
- Sostituire le animazioni procedurali con cicli disegnati; aggiungere `talk`/`interaction`.
- Test 3×3 delle tile e layer del fondale; valutare una compressione WebP lossless per gli atlanti.

## 8. Integrazione nel gioco (fatta)

- `public/assets/characters/<id>/pixel/`: 28 PNG 64×64 per personaggio (22 personaggi, 2,5 MB in totale), con gli stessi
  nomi di frame di `animations.json` (idle/walk 4 direzioni, `talk`, `interact`, `tool`, `stressed`, più i nomi NPC
  `idle_front`, `talk_front`, `interaction`). I frame espressivi derivano dall'idle frontale (cenno di 1 px).
- `asset_manifest.json`: nuovo campo opzionale `pixelSpritesDir` (schema zod aggiornato). `SpriteRepository` lo
  preferisce a `spritesDir`; `OfflineAssetCache` mette in cache solo la cartella realmente usata. Il personaggio
  `custom` (senza sheet) resta sul vecchio percorso.
- Le vecchie cartelle `sprites/` (ritagli provvisori delle sheet, ~12 MB) sono state eliminate e `spritesDir` rimosso dal
  manifest per questi 22 personaggi; il fallback resta nel codice per eventuali personaggi senza pixel art.
- Test: scala intera e arrotondamento, flag su `AnimatedSprite`, preferenza `pixelSpritesDir`, e un controllo su disco che
  ogni frame referenziato esista come PNG 64×64.

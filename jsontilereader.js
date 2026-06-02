(function (Scratch) {
  'use strict';

  if (!Scratch.extensions.unsandboxed) {
    throw new Error('Tilemap Renderer must run unsandboxed. Enable "Run without sandbox".');
  }

  const vm      = Scratch.vm;
  const runtime = vm.runtime;

  // internal state
  // weakmap: clone target to tile metadata
  const cloneData = new WeakMap();

  const clonesByZLayer = new Map();

  // flat set of all managed clones for quick existence checks
  const allManagedClones = new Set();

  runtime.on('targetWasRemoved', (target) => {
    if (!allManagedClones.has(target)) return;
    allManagedClones.delete(target);
    const data = cloneData.get(target);
    if (data) {
      const bucket = clonesByZLayer.get(data.zLayer);
      if (bucket) bucket.delete(target);
    }
  });

  // helpers

  function parseMap(jsonString) {
    try {
      return JSON.parse(jsonString);
    } catch (e) {
      console.error('[TilemapRenderer] Invalid JSON:', e.message);
      return null;
    }
  }

  /**
   * Tile grid (col, row) → Scratch stage (x, y).
   * Origin x/y = top-left corner of the map in Scratch coords.
   */
  function tileToScratch(col, row, tileSize, originX, originY) {
    return {
      x: originX + col * tileSize + tileSize / 2,
      y: originY - row * tileSize - tileSize / 2
    };
  }

  function setZLayer(clone, zLayer) {
    const renderer = runtime.renderer;
    if (!renderer || typeof renderer.setDrawableOrder !== 'function') return;

    renderer.setDrawableOrder(clone.drawableID, Infinity, 'sprite', true);

    const total = runtime.targets.filter(t => !t.isStage).length;
    const clamped   = Math.max(0, Math.min(zLayer, total - 1));
    const stepsBack = (total - 1) - clamped;

    if (stepsBack > 0) {
      // Negative order + isRelative=true moves the drawable back N steps
      renderer.setDrawableOrder(clone.drawableID, -stepsBack, 'sprite', false);
    }
  }

  /**
   * delete a single managed clone cleanly.
   */
  function disposeClone(clone) {
    runtime.stopForTarget(clone);
    runtime.disposeTarget(clone);
  }

  /**
   * core: spawn clones for one map layer at a given z-layer.
   */
  async function spawnClones(args, util) {
    const jsonStr    = String(args.JSON     ?? '');
    const layerArg   = String(args.LAYER    ?? '0');
    const originX    = Number(args.ORIGIN_X ?? -240);
    const originY    = Number(args.ORIGIN_Y ??  180);
    const zLayer     = Math.round(Number(args.Z_LAYER ?? 0));

    const map = parseMap(jsonStr);
    if (!map || !Array.isArray(map.layers)) {
      console.warn('[TilemapRenderer] No valid layers found in JSON.');
      return;
    }

    const tileSize = Number(map.tileSize) || 32;

    // resolve map layer by index/name
    let layer;
    if (/^\d+$/.test(layerArg)) {
      layer = map.layers[parseInt(layerArg, 10)] ?? null;
    } else {
      layer = map.layers.find(l => l.name === layerArg) ?? null;
    }

    if (!layer) {
      console.warn(`[TilemapRenderer] Map layer "${layerArg}" not found.`);
      return;
    }
    if (!Array.isArray(layer.tiles) || layer.tiles.length === 0) {
      console.warn('[TilemapRenderer] Layer has no tiles.');
      return;
    }

    const parentTarget = util.target;

    // ensure the z-layer bucket exists
    if (!clonesByZLayer.has(zLayer)) clonesByZLayer.set(zLayer, new Set());
    const bucket = clonesByZLayer.get(zLayer);

    for (const tile of layer.tiles) {
      const col        = Number(tile.x);
      const row        = Number(tile.y);
      const tileId     = String(tile.id ?? '0');
      const costumeIdx = parseInt(tileId, 10);           // 0-based for setCostume
      const costume1   = costumeIdx + 1;                 // 1-based for reporter
      const { x, y }   = tileToScratch(col, row, tileSize, originX, originY);

      const clone = parentTarget.makeClone();
      if (!clone) {
        console.warn('[TilemapRenderer] Clone limit reached — stopping early.');
        break;
      }

      // position
      clone.setXY(x, y);

      // costume (0-based internally, clamped to available costumes)
      const maxIdx = Math.max(0, clone.sprite.costumes.length - 1);
      clone.setCostume(Math.min(costumeIdx, maxIdx));

      // attach metadata
      cloneData.set(clone, {
        x, y,
        costume:  costume1,
        id:       tileId,
        mapLayer: layer.name ?? layerArg,
        zLayer
      });

      // register
      bucket.add(clone);
      allManagedClones.add(clone);

      // add to runtime (makes it appear on stage)
      runtime.targets.push(clone);
      runtime.fireTargetWasCreated(clone, parentTarget);

      // Set the render layer
      setZLayer(clone, zLayer);
    }
  }

  function getTileData(util) {
    return cloneData.get(util.target) ?? null;
  }

  // extension class

  class TilemapRenderer {
    getInfo() {
      return {
        id:     'tilemapRenderer',
        name:   'Tilemap Renderer',
        color1: '#2a7a4f',
        color2: '#1e5e3a',
        color3: '#174d2f',
        blocks: [

          // render block
          {
            opcode:    'renderTilemap',
            blockType: Scratch.BlockType.COMMAND,
            text:      'render tilemap [JSON] map layer [LAYER] origin x [ORIGIN_X] origin y [ORIGIN_Y] z-layer [Z_LAYER]',
            arguments: {
              JSON: {
                type:         Scratch.ArgumentType.STRING,
                defaultValue: '{"tileSize":32,"layers":[{"name":"Layer_0","tiles":[{"id":"0","x":0,"y":0}]}]}'
              },
              LAYER: {
                type:         Scratch.ArgumentType.STRING,
                defaultValue: '0'
              },
              ORIGIN_X: {
                type:         Scratch.ArgumentType.NUMBER,
                defaultValue: -240
              },
              ORIGIN_Y: {
                type:         Scratch.ArgumentType.NUMBER,
                defaultValue: 180
              },
              Z_LAYER: {
                type:         Scratch.ArgumentType.NUMBER,
                defaultValue: 0
              }
            }
          },

          // clone clearer
          {
            opcode:    'clearAllClones',
            blockType: Scratch.BlockType.COMMAND,
            text:      'clear tilemap clones'
          },

          // clear by z-layer
          {
            opcode:    'clearZLayerClones',
            blockType: Scratch.BlockType.COMMAND,
            text:      'clear tilemap clones for z-layer [Z_LAYER]',
            arguments: {
              Z_LAYER: {
                type:         Scratch.ArgumentType.NUMBER,
                defaultValue: 0
              }
            }
          },

          '---',

          //reporters
          {
            opcode:    'getTileX',
            blockType: Scratch.BlockType.REPORTER,
            text:      'tile x'
          },
          {
            opcode:    'getTileY',
            blockType: Scratch.BlockType.REPORTER,
            text:      'tile y'
          },
          {
            opcode:    'getTileCostume',
            blockType: Scratch.BlockType.REPORTER,
            text:      'tile costume'
          },
          {
            opcode:    'getTileId',
            blockType: Scratch.BlockType.REPORTER,
            text:      'tile id'
          },
          {
            opcode:    'getTileMapLayer',
            blockType: Scratch.BlockType.REPORTER,
            text:      'tile map layer'
          },
          {
            opcode:    'getTileZLayer',
            blockType: Scratch.BlockType.REPORTER,
            text:      'tile z-layer'
          },

          '---',

          {
            opcode:    'isTileClone',
            blockType: Scratch.BlockType.BOOLEAN,
            text:      'is tile clone?'
          }
        ]
      };
    }

// implementations

    async renderTilemap(args, util) {
      await spawnClones(args, util);
    }

    clearAllClones() {
      for (const clone of allManagedClones) disposeClone(clone);
      allManagedClones.clear();
      clonesByZLayer.clear();
    }

    clearZLayerClones(args) {
      const zLayer = Math.round(Number(args.Z_LAYER ?? 0));
      const bucket = clonesByZLayer.get(zLayer);
      if (!bucket) return;
      for (const clone of bucket) {
        allManagedClones.delete(clone);
        disposeClone(clone);
      }
      clonesByZLayer.delete(zLayer);
    }

    getTileX(args, util)        { return getTileData(util)?.x        ?? 0;  }
    getTileY(args, util)        { return getTileData(util)?.y        ?? 0;  }
    getTileCostume(args, util)  { return getTileData(util)?.costume  ?? 1;  }
    getTileId(args, util)       { return getTileData(util)?.id       ?? '0';}
    getTileMapLayer(args, util) { return getTileData(util)?.mapLayer ?? ''; }
    getTileZLayer(args, util)   { return getTileData(util)?.zLayer   ?? 0;  }
    isTileClone(args, util)     { return cloneData.has(util.target);         }
  }

  Scratch.extensions.register(new TilemapRenderer());

})(Scratch);

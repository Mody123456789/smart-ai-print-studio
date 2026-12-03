import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';

export interface BuildPlateAssets {
  available: boolean;
  source: 'orca' | 'custom';
  model_url: string | null;
  texture_url: string | null;
  bed_size?: [number, number] | null;
  model_offset_z?: number;
  /** Native printer XY offset, including Orca's corner-origin BBL exception. */
  model_offset_xy?: [number, number] | null;
  profile_name?: string;
}

/** Orca Bed3D.cpp: authored model origin → printable center; never fit its bbox. */
export function alignOrcaBedGeometry(geometry: THREE.BufferGeometry, width: number, depth: number,
  modelOffsetZ = -0.45, modelOffsetXY: [number, number] = [width / 2, depth / 2]): THREE.BufferGeometry {
  geometry.rotateX(-Math.PI / 2);
  // Native printer Y grows toward the back; viewport Z grows toward the front.
  geometry.translate(modelOffsetXY[0], modelOffsetZ, depth - modelOffsetXY[1]);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  return geometry;
}

/** Neutral Orca-style custom surface. Grid spacing is physical, not proportional. */
export function drawBuildPlateTexture(ctx: CanvasRenderingContext2D, widthPx: number, heightPx: number,
  widthMm: number, depthMm: number, _plateType = '', branding = true): void {
  if (![widthPx, heightPx, widthMm, depthMm].every(n => Number.isFinite(n) && n > 0)) return;
  const sx = widthPx / widthMm, sy = heightPx / depthMm;
  ctx.fillStyle = '#414148';
  ctx.fillRect(0, 0, widthPx, heightPx);
  for (const major of [false, true]) {
    ctx.strokeStyle = major ? 'rgba(230,230,230,.36)' : 'rgba(230,230,230,.16)';
    ctx.lineWidth = (major ? .16 : .07) * Math.min(sx, sy);
    ctx.beginPath();
    for (let x = 10; x < widthMm; x += 10) {
      if ((x % 50 === 0) !== major) continue;
      ctx.moveTo(x * sx, 0); ctx.lineTo(x * sx, heightPx);
    }
    for (let y = 10; y < depthMm; y += 10) {
      if ((y % 50 === 0) !== major) continue;
      ctx.moveTo(0, y * sy); ctx.lineTo(widthPx, y * sy);
    }
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(230,230,230,.66)';
  ctx.lineWidth = .22 * Math.min(sx, sy);
  ctx.strokeRect(0, 0, widthPx, heightPx);
  if (!branding) return;
  const icon = Math.min(11, depthMm * .065) * Math.min(sx, sy);
  const font = icon * .44;
  const labelWidth = icon * 3.1;
  const left = widthPx - labelWidth - widthMm * .045 * sx;
  const top = heightPx - icon - depthMm * .045 * sy;
  ctx.save();
  ctx.translate(left, top);
  ctx.fillStyle = '#bcbec0';
  ctx.beginPath();
  ctx.moveTo(icon * .1, 0); ctx.lineTo(icon * .9, 0); ctx.lineTo(icon * .5, icon * .65);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#414148';
  ctx.beginPath(); ctx.arc(icon * .5, icon * .22, icon * .11, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#bcbec0';
  ctx.beginPath(); ctx.arc(icon * .5, icon * .22, icon * .045, 0, Math.PI * 2); ctx.fill();
  for (let i = 0; i < 3; i++) ctx.fillRect(icon * (.28 - i * .07), icon * (.72 + i * .095), icon * (.44 + i * .14), icon * .045);
  ctx.font = `600 ${font}px Arial, sans-serif`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText('SmartPrint', icon * 1.1, icon * .5);
  ctx.restore();
}

export async function fetchBuildPlateAssets(printerBrand: string | undefined, printerName: string | undefined,
  width: number, depth: number, signal?: AbortSignal): Promise<BuildPlateAssets> {
  const query = new URLSearchParams({ printer: printerName || '', bed_x: String(width), bed_y: String(depth) });
  if (printerBrand) query.set('brand', printerBrand);
  const response = await fetch(`/api/slicer/bed_assets?${query}`, { signal });
  if (!response.ok) throw new Error(`Bed assets request failed (${response.status})`);
  const assets = await response.json();
  // Legacy endpoints guessed a Prusa default. Require an explicit verified match.
  return assets.available === true ? assets : { available: false, source: 'custom', model_url: null, texture_url: null };
}

export interface BuildPlatePresentationOptions {
  group: THREE.Group;
  width: number;
  depth: number;
  printerBrand?: string;
  printerName?: string;
  plateType?: string;
  surface?: THREE.Mesh;
  fallback?: THREE.Mesh;
  onChange?: () => void;
}

/** Owns only its generated meshes/textures; returns cleanup immediately for React. */
export function loadBuildPlatePresentation(options: BuildPlatePresentationOptions): () => void {
  const { group, width, depth, printerBrand, printerName, plateType, onChange } = options;
  const abort = new AbortController();
  let disposed = false;
  let nativeMesh: THREE.Mesh | null = null;
  let texture: THREE.CanvasTexture | null = null;
  let image: HTMLImageElement | null = null;
  const fallback = options.fallback || new THREE.Mesh(new THREE.BoxGeometry(width, 3.5, depth),
    new THREE.MeshStandardMaterial({ color: 0x414148, roughness: .65, metalness: .2 }));
  if (!options.fallback) { fallback.position.set(width / 2, -1.75, depth / 2); group.add(fallback); }
  const surface = options.surface || new THREE.Mesh(new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
  if (!options.surface) { surface.position.set(width / 2, .05, depth / 2); group.add(surface); }
  const material = surface.material as THREE.MeshBasicMaterial;
  const originalMap = material.map;
  const originalFallbackVisible = fallback.visible;
  fallback.visible = true;
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(4096, Math.max(500, Math.round(width * 10)));
  canvas.height = Math.min(4096, Math.max(500, Math.round(depth * 10)));
  const context = canvas.getContext('2d');
  const updateTexture = () => {
    if (disposed || !context) return;
    texture?.dispose();
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    material.map = texture;
    material.needsUpdate = true;
    onChange?.();
  };
  if (context) { drawBuildPlateTexture(context, canvas.width, canvas.height, width, depth, plateType); updateTexture(); }

  void fetchBuildPlateAssets(printerBrand, printerName, width, depth, abort.signal).then(assets => {
    if (disposed || !assets.available) return;
    if (assets.model_url) {
      void fetch(assets.model_url, { signal: abort.signal }).then(response => {
        if (!response.ok) throw new Error('Native Orca plate unavailable');
        return response.arrayBuffer();
      }).then(buffer => {
        if (disposed) return;
        const geometry = alignOrcaBedGeometry(new STLLoader().parse(buffer), width, depth,
          assets.model_offset_z ?? -.45, assets.model_offset_xy ?? [width / 2, depth / 2]);
        nativeMesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x414148, roughness: .65, metalness: .2 }));
        nativeMesh.name = '__officialOrcaBed';
        nativeMesh.receiveShadow = true;
        group.add(nativeMesh);
        fallback.visible = false;
        onChange?.();
      }).catch(() => { /* The exact-mm custom slab remains when an asset cannot load. */ });
    }
    if (assets.texture_url && context) {
      image = new Image();
      image.onload = () => {
        if (disposed || !context || !image) return;
        drawBuildPlateTexture(context, canvas.width, canvas.height, width, depth, plateType, false);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        updateTexture();
      };
      image.src = assets.texture_url;
    }
  }).catch(() => { /* A custom, accurately sized plate is a valid fallback. */ });

  return () => {
    disposed = true;
    abort.abort();
    if (image) { image.onload = null; image.src = ''; }
    if (nativeMesh) {
      group.remove(nativeMesh); nativeMesh.geometry.dispose();
      (nativeMesh.material as THREE.Material).dispose();
    }
    if (material.map === texture) { material.map = originalMap; material.needsUpdate = true; }
    texture?.dispose();
    fallback.visible = originalFallbackVisible;
    for (const [mesh, owned] of [[surface, !options.surface], [fallback, !options.fallback]] as const) {
      if (owned) { group.remove(mesh); mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }
    }
  };
}

import React, { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { exportMeshesAsStl, groundMesh, splitConnectedGeometry } from '../utils/sceneObjects';
import { getBuildVolumeIssues, getMeshDimensions, getMeshWorldBounds, applyPrinterScale, readPrinterScale } from '../utils/buildVolume';
import type { BuildVolumeIssue } from '../utils/buildVolume';
import { createPlateConfig, getPlateSliceSettings, updatePlateSettings, type PlateConfig, type PlateSliceSettings } from '../utils/plateSettings';
import { drawBuildPlateTexture, loadBuildPlatePresentation } from '../utils/buildPlate';
import { createObjectManifest } from '../utils/printFindings';
import type { FindingLocation, ObjectManifestEntry } from '../types/printFindings';
import { useSkin, VIEWPORT_TONES } from '../theme/skinStore';
import {
  type PrusaMeasureFilter,
  type WorldMeasuredFeature,
  buildPrusaMeasureCache,
  pickPrusaFeature,
  computePrusaMeasurement,
  reprojectWorldFeature,
} from '../utils/prusaMeasureEngine';
import {
  Plus,
  RotateCw,
  Move,
  Maximize2,
  Ruler,
  Lock,
  Unlock,
  Settings,
  Upload,
  X,
  Box,
  AlertTriangle,
  Undo2,
  Redo2,
  Scissors,
  Paintbrush,
  Type,
  Layers,
  Copy,
  Trash2,
  Check,
  Sliders,
  Sparkles,
  Grid,
  Pencil
} from 'lucide-react';

export interface ModelTransform {
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number }; // degrees
  scale: { x: number; y: number; z: number }; // percentage, 100 = 1.0x
}

export interface ModelParsedStats {
  width: number;
  depth: number;
  height: number;
  triangles: number;
  volumeCm3?: number;
}

export interface FilamentSlotInfo {
  id: number;
  color: string;
  type: string;
  name: string;
}

export interface SceneObjectInfo {
  id: string;
  name: string;
  plateId: number;
  selected: boolean;
  printable: boolean;
}
export interface SceneSnapshot {
  boundsIssues?: BuildVolumeIssue[];
  objects: SceneObjectInfo[];
  plates: Array<{ id: number; name: string; locked: boolean; objectCount: number }>;
  activePlateId: number;
  revision: number;
}
export interface ExportedPlate {
  id: number;
  name: string;
  file: File;
  settings: PlateSliceSettings;
  object_manifest?: ObjectManifestEntry[];
}
export type { PlateSliceSettings } from '../utils/plateSettings';
export interface ThreeCanvasHandle {
  setInteractionLocked(locked: boolean): void;
  importFiles(files: File[]): Promise<void>;
  exportPlates(scope: 'plate' | 'all'): ExportedPlate[];
  selectObject(id: string): void;
  locateFinding(location: FindingLocation): void;
  setObjectPrintable(id: string, printable: boolean): void;
  deleteSelected(): void;
  moveSelectedToPlate(plateId: number): void;
}

export interface ThreeCanvasProps {
  isActive?: boolean;
  onSceneChange?: (snapshot: SceneSnapshot) => void;
  file?: File | null;
  activeModelName?: string | null;
  bedDimensions?: { x: number; y: number; z: number };
  transform?: ModelTransform;
  filamentColor?: string;
  wireframeMode?: boolean;
  plateType?: string;
  activeTool?: string;
  onActiveToolChange?: (tool: string) => void;
  cutZ?: number;
  onTransformChange?: (transform: ModelTransform) => void;
  onModelParsed?: (stats: ModelParsedStats | null) => void;
  modelStats?: ModelParsedStats | null;
  onDeleteModel?: () => void;
  onSelectHandyModel?: (name: string) => void;
  onImportFileClick?: () => void;
  printerBrand?: string;
  printerName?: string;
  filamentSlots?: FilamentSlotInfo[];
  onPlateTypeChange?: (plateType: string) => void;
  onPrintSequenceChange?: (seq: string) => void;
  onSpiralVaseChange?: (spiral: boolean) => void;
}

type PrimitiveType = 'Cube' | 'Cylinder' | 'Sphere' | 'Cone' | 'Disc' | 'Torus';
// These editors need mesh/project metadata that the STL slicing boundary cannot carry.
// Keep their affordances visible, but never present a viewport overlay as printable work.
const UNSUPPORTED_TOOLS: Record<string, string> = {
  cut: 'Cut unavailable: watertight capped cutting is not implemented in SmartPrint.',
  splitParts: 'Split to Parts unavailable: linked part and assembly metadata is not supported. Use Split to Objects.',
  variableLayerHeight: 'Variable Layer Height unavailable: painted layer ranges are not sent to the slicing engine.',
  supportPainting: 'Support Painting unavailable: painted enforcer/blocker regions are not exported. Use automatic supports in the Support tab.',
  seamPainting: 'Seam Painting unavailable: painted seam regions are not exported. Use the global seam setting.',
  colorPainting: 'Color Painting unavailable: painted material regions are not exported.',
  textShape: 'Text Shape unavailable: printable text mesh generation is not implemented.',
  assembly: 'Assembly unavailable: face and point mating constraints are not implemented.',
  brimEars: 'Brim Ears unavailable: custom ear geometry is not exported. Use the global brim settings.',
  meshBoolean: 'Mesh Boolean unavailable: watertight solid boolean operations are not implemented.',
};

function arrangeMeshesOnBed(meshes: THREE.Mesh[], bedX: number, bedY: number, spacing: number) {
  if (!Number.isFinite(spacing) || spacing < 0) throw new Error('Object spacing must be a non-negative number.');
  let x = 5, z = 5, rowDepth = 0;
  const placements = meshes.map((mesh) => {
    mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(mesh, true);
    const size = box.getSize(new THREE.Vector3());
    if (size.x > bedX - 10 || size.z > bedY - 10) {
      throw new Error(`${mesh.name || 'Object'} is larger than the build plate. Scale it before arranging.`);
    }
    if (x + size.x > bedX - 5 && x > 5) { x = 5; z += rowDepth + spacing; rowDepth = 0; }
    if (z + size.z > bedY - 5) throw new Error('Objects do not fit on this plate. Reduce spacing or move objects to another plate.');
    const placement = { mesh, dx: x - box.min.x, dz: z - box.min.z };
    x += size.x + spacing;
    rowDepth = Math.max(rowDepth, size.z);
    return placement;
  });
  // Validate the complete packing before moving anything.
  for (const { mesh, dx, dz } of placements) {
    mesh.position.x += dx;
    mesh.position.z += dz;
    groundMesh(mesh);
    delete mesh.userData.modelTransform;
  }
}
type MeasureFilter = PrusaMeasureFilter;
type MeasuredFeature = WorldMeasuredFeature;

const PRIMITIVE_TYPES: PrimitiveType[] = ['Cube', 'Cylinder', 'Sphere', 'Cone', 'Disc', 'Torus'];
const BED_TYPE_OPTIONS = [
  'Smooth High Temp Plate',
  'Textured PEI Plate',
  'Cool Plate',
  'Engineering Plate',
  'SuperTack Plate',
];

function createPrimitiveGeometry(type: PrimitiveType): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry;
  switch (type) {
    case 'Cube':
      geo = new THREE.BoxGeometry(20, 20, 20);
      break;
    case 'Cylinder':
      geo = new THREE.CylinderGeometry(12, 12, 24, 36);
      break;
    case 'Sphere':
      geo = new THREE.SphereGeometry(14, 32, 24);
      break;
    case 'Cone':
      geo = new THREE.ConeGeometry(14, 24, 36);
      break;
    case 'Disc':
      geo = new THREE.CylinderGeometry(18, 18, 3, 48);
      break;
    case 'Torus':
      geo = new THREE.TorusGeometry(14, 5, 20, 40);
      geo.rotateX(-Math.PI / 2);
      break;
  }
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  if (nonIdx !== geo) geo.dispose();
  nonIdx.center();
  nonIdx.computeBoundingBox();
  if (nonIdx.boundingBox) {
    nonIdx.translate(0, -nonIdx.boundingBox.min.y, 0);
  }
  nonIdx.computeVertexNormals();
  return nonIdx;
}

function mirrorGeometryAxis(geometry: THREE.BufferGeometry, axis: 'x' | 'y' | 'z'): THREE.BufferGeometry {
  const nonIdx = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const posAttr = nonIdx.attributes.position;
  if (!posAttr) return nonIdx;
  const arr = posAttr.array as Float32Array;
  const idxOffset = axis === 'x' ? 0 : axis === 'y' ? 2 : 1; // Three.js Y is bed Z height; bed Y is Three.js Z
  for (let i = 0; i < posAttr.count; i++) {
    arr[i * 3 + idxOffset] = -arr[i * 3 + idxOffset];
  }
  // Flip triangle winding so normals remain outward-facing
  for (let i = 0; i + 2 < posAttr.count; i += 3) {
    const i1 = (i + 1) * 3;
    const i2 = (i + 2) * 3;
    for (let c = 0; c < 3; c++) {
      const tmp = arr[i1 + c];
      arr[i1 + c] = arr[i2 + c];
      arr[i2 + c] = tmp;
    }
  }
  posAttr.needsUpdate = true;
  nonIdx.computeBoundingBox();
  if (nonIdx.boundingBox) {
    nonIdx.translate(0, -nonIdx.boundingBox.min.y, 0);
  }
  nonIdx.computeVertexNormals();
  return nonIdx;
}


function clipGeometryByPlane(
  geometry: THREE.BufferGeometry,
  localPlane: THREE.Plane,
  keepUpper: boolean,
  keepLower: boolean
): THREE.BufferGeometry | null {
  const src = geometry.index ? geometry.toNonIndexed() : geometry;
  const posAttr = src.attributes?.position;
  if (!posAttr || posAttr.count < 3) return null;

  const triCount = Math.floor(posAttr.count / 3);
  const outPositions: number[] = [];

  const clipSide = (sideSign: 1 | -1, yOffset: number) => {
    const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const crossPoints: THREE.Vector3[] = [];

    const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
      outPositions.push(
        a.x, a.y + yOffset, a.z,
        b.x, b.y + yOffset, b.z,
        c.x, c.y + yOffset, c.z
      );
    };

    const lerpPlane = (a: THREE.Vector3, b: THREE.Vector3, da: number, db: number) => {
      const denom = da - db;
      const t = Math.abs(denom) < 1e-8 ? 0.5 : da / denom;
      return new THREE.Vector3().lerpVectors(a, b, Math.max(0, Math.min(1, t)));
    };

    for (let t = 0; t < triCount; t++) {
      v[0].fromBufferAttribute(posAttr, t * 3);
      v[1].fromBufferAttribute(posAttr, t * 3 + 1);
      v[2].fromBufferAttribute(posAttr, t * 3 + 2);

      const d = [
        localPlane.distanceToPoint(v[0]) * sideSign,
        localPlane.distanceToPoint(v[1]) * sideSign,
        localPlane.distanceToPoint(v[2]) * sideSign,
      ];

      const insideIdx: number[] = [];
      const outsideIdx: number[] = [];
      for (let i = 0; i < 3; i++) {
        if (d[i] >= -1e-5) insideIdx.push(i);
        else outsideIdx.push(i);
      }

      if (insideIdx.length === 3) {
        pushTri(v[0], v[1], v[2]);
      } else if (insideIdx.length === 1) {
        const i0 = insideIdx[0];
        const i1 = (i0 + 1) % 3;
        const i2 = (i0 + 2) % 3;
        const p01 = lerpPlane(v[i0], v[i1], d[i0], d[i1]);
        const p02 = lerpPlane(v[i0], v[i2], d[i0], d[i2]);
        pushTri(v[i0], p01, p02);
        crossPoints.push(p01, p02);
      } else if (insideIdx.length === 2) {
        const o = outsideIdx[0];
        const i1 = (o + 1) % 3;
        const i2 = (o + 2) % 3;
        const p1o = lerpPlane(v[i1], v[o], d[i1], d[o]);
        const p2o = lerpPlane(v[i2], v[o], d[i2], d[o]);
        pushTri(v[i1], v[i2], p2o);
        pushTri(v[i1], p2o, p1o);
        crossPoints.push(p1o, p2o);
      }
    }

    // Add planar cap fan when crossing segments form a loop
    if (crossPoints.length >= 6) {
      const centroid = new THREE.Vector3();
      for (const pt of crossPoints) centroid.add(pt);
      centroid.divideScalar(crossPoints.length);
      const capNormal = localPlane.normal.clone().multiplyScalar(-sideSign);
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const cross = new THREE.Vector3();
      for (let i = 0; i + 1 < crossPoints.length; i += 2) {
        const a = crossPoints[i];
        const b = crossPoints[i + 1];
        e1.subVectors(a, centroid);
        e2.subVectors(b, centroid);
        cross.crossVectors(e1, e2);
        if (cross.dot(capNormal) >= 0) {
          pushTri(centroid, a, b);
        } else {
          pushTri(centroid, b, a);
        }
      }
    }
  };

  if (keepUpper && keepLower) {
    clipSide(-1, 0);
    clipSide(1, 2.5);
  } else if (keepUpper) {
    clipSide(1, 0);
  } else if (keepLower) {
    clipSide(-1, 0);
  }

  if (outPositions.length < 9) return null;
  const outGeo = new THREE.BufferGeometry();
  outGeo.setAttribute('position', new THREE.Float32BufferAttribute(outPositions, 3));
  outGeo.computeBoundingBox();
  outGeo.computeVertexNormals();
  return outGeo;
}

function disposeGroupChildren(group: THREE.Group | null) {
  if (!group) return;
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
        obj.geometry?.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) {
          mat.forEach((m) => {
            if ((m as THREE.MeshBasicMaterial).map) (m as THREE.MeshBasicMaterial).map?.dispose();
            m.dispose();
          });
        } else if (mat) {
          if ((mat as THREE.MeshBasicMaterial).map) (mat as THREE.MeshBasicMaterial).map?.dispose();
          mat.dispose();
        }
      }
    });
  }
}

// Global cache for decoded STLs and per-geometry surface area
const surfaceAreaCache = new WeakMap<THREE.BufferGeometry, number>();

const HANDY_MODELS = [
  '3DBenchy.stl',
  'OrcaCube_v2.stl',
  'Voron_Design_Cube_v7.stl',
  'calicat.stl',
  'Stanford_Bunny.stl',
];

function computeGeometrySurfaceArea(
  geometry: THREE.BufferGeometry,
  sx = 1,
  sy = 1,
  sz = 1
): number {
  const posAttr = geometry.attributes?.position;
  if (!posAttr || posAttr.count < 3) return 0;

  const isUniform = Math.abs(sx - sy) < 1e-6 && Math.abs(sy - sz) < 1e-6;
  if (isUniform) {
    const cached = surfaceAreaCache.get(geometry);
    if (cached !== undefined) {
      return cached * sx * sx;
    }
  }

  const index = geometry.index;
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let area = 0;
  const scaleX = isUniform ? 1 : sx;
  const scaleY = isUniform ? 1 : sy;
  const scaleZ = isUniform ? 1 : sz;

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    v0.fromBufferAttribute(posAttr, i0);
    v1.fromBufferAttribute(posAttr, i1);
    v2.fromBufferAttribute(posAttr, i2);

    e1.set((v1.x - v0.x) * scaleX, (v1.y - v0.y) * scaleY, (v1.z - v0.z) * scaleZ);
    e2.set((v2.x - v0.x) * scaleX, (v2.y - v0.y) * scaleY, (v2.z - v0.z) * scaleZ);
    cross.crossVectors(e1, e2);
    area += 0.5 * cross.length();
  }

  if (isUniform) {
    surfaceAreaCache.set(geometry, area);
    return area * sx * sx;
  }
  return area;
}

function computeGeometryVolumeCm3(geometry: THREE.BufferGeometry): number {
  const posAttr = geometry.attributes?.position;
  if (!posAttr || posAttr.count < 3) return 0;

  const index = geometry.index;
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let signedVol = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    v0.fromBufferAttribute(posAttr, i0);
    v1.fromBufferAttribute(posAttr, i1);
    v2.fromBufferAttribute(posAttr, i2);

    cross.crossVectors(v1, v2);
    signedVol += v0.dot(cross) / 6;
  }

  return Math.round((Math.abs(signedVol) / 1000) * 100) / 100;
}

interface PlanarFaceCluster {
  positions: Float32Array;
  normal: THREE.Vector3;
  area: number;
}

function computeMeshWorldBox(mesh: THREE.Mesh): THREE.Box3 {
  const box = new THREE.Box3();
  const posAttr = mesh.geometry?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return box;
  const v = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    box.expandByPoint(v);
  }
  return box;
}

function extractPlanarFaceClusters(geometry: THREE.BufferGeometry): PlanarFaceCluster[] {
  const posAttr = geometry.attributes?.position;
  if (!posAttr || posAttr.count < 3) return [];

  if (!geometry.boundingBox) {
    geometry.computeBoundingBox();
  }
  const diag = geometry.boundingBox
    ? geometry.boundingBox.getSize(new THREE.Vector3()).length()
    : 50;
  const offsetBinSize = Math.max(0.5, diag * 0.015);

  const index = geometry.index;
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();
  const n = new THREE.Vector3();

  interface ClusterAccum {
    area: number;
    weightedNormal: THREE.Vector3;
    positions: number[];
  }

  const clusters = new Map<string, ClusterAccum>();
  let totalArea = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    v0.fromBufferAttribute(posAttr, i0);
    v1.fromBufferAttribute(posAttr, i1);
    v2.fromBufferAttribute(posAttr, i2);

    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    cross.crossVectors(e1, e2);
    const crossLen = cross.length();
    const area = 0.5 * crossLen;
    if (!isFinite(area) || area < 1e-6) continue;

    n.copy(cross).divideScalar(crossLen);
    const d = n.dot(v0);

    const bx = Math.round(n.x * 6) || 0;
    const by = Math.round(n.y * 6) || 0;
    const bz = Math.round(n.z * 6) || 0;
    const bd = Math.round(d / offsetBinSize) || 0;
    const key = `${bx},${by},${bz}|${bd}`;

    totalArea += area;

    let acc = clusters.get(key);
    if (!acc) {
      acc = {
        area: 0,
        weightedNormal: new THREE.Vector3(),
        positions: [],
      };
      clusters.set(key, acc);
    }
    acc.area += area;
    acc.weightedNormal.addScaledVector(n, area);
    acc.positions.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
  }

  const minArea = Math.max(1.5, totalArea * 0.002);
  const sorted = Array.from(clusters.values())
    .filter((c) => c.area >= minArea && c.weightedNormal.lengthSq() > 1e-10)
    .sort((a, b) => b.area - a.area)
    .slice(0, 36);

  return sorted.map((c) => ({
    positions: new Float32Array(c.positions),
    normal: c.weightedNormal.clone().normalize(),
    area: c.area,
  }));
}

// Single Icon Component (Prevents duplicate stacked icons, renders crisp 24x24 SVG)
const ToolbarIcon: React.FC<{
  src: string;
  alt: string;
  fallback: React.ReactNode;
  active?: boolean;
}> = ({ src, alt, fallback, active = false }) => {
  const [hasError, setHasError] = useState(false);

  if (hasError) {
    return (
      <span
        className={`w-6 h-6 flex items-center justify-center ${
          active ? 'text-fc-accentBright' : 'text-fc-textSecondary'
        }`}
      >
        {fallback}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      onError={() => setHasError(true)}
      className={`w-6 h-6 object-contain block pointer-events-none select-none ${
        active ? 'fc-orca-icon-active' : 'fc-orca-icon'
      }`}
    />
  );
};

export const ThreeCanvas = React.memo(forwardRef<ThreeCanvasHandle, ThreeCanvasProps>(({
  isActive = true,
  file,
  activeModelName = null,
  bedDimensions = { x: 250, y: 210, z: 210 },
  transform = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 100, y: 100, z: 100 } },
  filamentColor = '#009688',
  wireframeMode = false,
  plateType = 'Smooth High Temp Plate',
  activeTool = 'none',
  onActiveToolChange,
  cutZ = 10,
  onTransformChange,
  onModelParsed,
  modelStats = null,
  onDeleteModel,
  onSelectHandyModel,
  onImportFileClick,
  printerBrand = 'Prusa',
  printerName = 'Prusa MK3S 0.25 nozzle',
  filamentSlots,
  onPlateTypeChange,
  onPrintSequenceChange,
  onSpiralVaseChange,
  onSceneChange,
}, forwardedRef) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const bedDimensionsRef = useRef(bedDimensions);
  bedDimensionsRef.current = bedDimensions;
  const { skin } = useSkin();
  const viewportBgHex = VIEWPORT_TONES[skin.viewportTone]?.bg || '#1a1a1d';
  const viewportBgHexRef = useRef(viewportBgHex);
  viewportBgHexRef.current = viewportBgHex;
  const filamentColorRef = useRef(filamentColor);
  filamentColorRef.current = filamentColor;

  // References preserved across renders
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const orbitControlsRef = useRef<OrbitControls | null>(null);
  const transformControlsRef = useRef<TransformControls | null>(null);
  const interactionLockedRef = useRef(false);
  const cancelInteractionRef = useRef<() => void>(() => {});
  const modelMeshRef = useRef<THREE.Mesh | null>(null);
  const sceneMeshesRef = useRef<THREE.Mesh[]>([]);
  const sceneRevisionRef = useRef(0);
  const lastNotifiedMatricesRef = useRef<Map<string, number[]>>(new Map());
  const findingHighlightRef = useRef<THREE.Box3Helper | null>(null);
  const pendingFindingRef = useRef<FindingLocation | null>(null);
  const [worldDimensions, setWorldDimensions] = useState<{width: number; depth: number; height: number} | null>(null);
  const sceneChangeRef = useRef(onSceneChange);
  sceneChangeRef.current = onSceneChange;
  const activePlateRef = useRef(1);
  const selectMeshRef = useRef<(mesh: THREE.Mesh | null) => void>(() => {});
  const importFilesRef = useRef<(files: File[]) => Promise<void>>(async () => {});
  const deleteSelectedRef = useRef<() => void>(() => {});
  const notifyScene = useCallback((changed = true) => {
    let transformChanged = false;
    const matrices = new Map<string, number[]>();
    for (const mesh of sceneMeshesRef.current) {
      mesh.updateWorldMatrix(true, false);
      const elements = Array.from(mesh.matrixWorld.elements);
      const previous = lastNotifiedMatricesRef.current.get(mesh.uuid);
      if (previous && elements.some((value, index) => Math.abs(value - previous[index]) > 1e-7)) {
        transformChanged = true;
      }
      matrices.set(mesh.uuid, elements);
    }
    lastNotifiedMatricesRef.current = matrices;
    if (changed || transformChanged) {
      sceneRevisionRef.current++;
      const highlight = findingHighlightRef.current;
      if (highlight) {
        highlight.removeFromParent(); highlight.geometry.dispose();
        (highlight.material as THREE.Material).dispose(); findingHighlightRef.current = null;
      }
    }
    setWorldDimensions(modelMeshRef.current ? getMeshDimensions(modelMeshRef.current) : null);
    const snapshot: SceneSnapshot = {
      boundsIssues: getBuildVolumeIssues(sceneMeshesRef.current.filter(mesh => mesh.userData.printable !== false), bedDimensionsRef.current),
      objects: sceneMeshesRef.current.map((mesh) => ({
        id: mesh.uuid, name: mesh.name, plateId: mesh.userData.plateId,
        selected: mesh === modelMeshRef.current, printable: mesh.userData.printable !== false,
      })),
      plates: platesRef.current.map((plate) => ({
        id: plate.id, name: plate.name, locked: plate.locked,
        objectCount: sceneMeshesRef.current.filter((mesh) => mesh.userData.plateId === plate.id).length,
      })),
      activePlateId: activePlateRef.current,
      revision: sceneRevisionRef.current,
    };
    sceneChangeRef.current?.(snapshot);
    (window as any).__sceneObjects = sceneMeshesRef.current;
    (window as any).__sceneSnapshot = snapshot;
    needsRenderRef.current = true;
  }, []);
  const selectionBracketsRef = useRef<THREE.LineSegments | null>(null);
  const footprintMeshRef = useRef<THREE.Mesh | null>(null);
  const fallbackBedBaseRef = useRef<THREE.Mesh | null>(null);
  const prusaBedMeshRef = useRef<THREE.Mesh | null>(null);
  const surfacePlaneRef = useRef<THREE.Mesh | null>(null);
  const bedGroupRef = useRef<THREE.Group | null>(null);
  const faceOverlayGroupRef = useRef<THREE.Group | null>(null);
  const hoveredFaceMeshRef = useRef<THREE.Mesh | null>(null);
  const cutPlaneMeshRef = useRef<THREE.Mesh | null>(null);
  const paintOverlayGroupRef = useRef<THREE.Group | null>(null);
  const textOverlayGroupRef = useRef<THREE.Group | null>(null);
  const brimEarsGroupRef = useRef<THREE.Group | null>(null);
  const measureOverlayGroupRef = useRef<THREE.Group | null>(null);
  const measureHoverGroupRef = useRef<THREE.Group | null>(null);
  const measureSelectionGroupRef = useRef<THREE.Group | null>(null);
  const needsRenderRef = useRef<boolean>(true);

  const transformRef = useRef(transform);
  transformRef.current = transform;
  const groundedOffsetRef = useRef<number>(0);

  const onTransformChangeRef = useRef(onTransformChange);
  onTransformChangeRef.current = onTransformChange;

  const onModelParsedRef = useRef(onModelParsed);
  onModelParsedRef.current = onModelParsed;

  const [internalActiveTool, setInternalActiveTool] = useState<string>('none');
  const requestedActiveTool = onActiveToolChange ? activeTool : internalActiveTool;
  const effectiveActiveTool = UNSUPPORTED_TOOLS[requestedActiveTool] ? 'none' : requestedActiveTool;
  const setEffectiveActiveTool = useCallback(
    (tool: string) => {
      if (interactionLockedRef.current) return;
      if (UNSUPPORTED_TOOLS[tool]) {
        setLoadErrorToast(UNSUPPORTED_TOOLS[tool]);
        return;
      }
      if (onActiveToolChange) onActiveToolChange(tool);
      else setInternalActiveTool(tool);
    },
    [onActiveToolChange]
  );

  const [generatedModelName, setGeneratedModelName] = useState<string | null>(null);

  const [isLoadingModel, setIsLoadingModel] = useState<boolean>(false);
  const [loadErrorToast, setLoadErrorToast] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const showStatusToast = useCallback((msg: string) => {
    setStatusToast(msg);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setStatusToast(null);
      statusTimerRef.current = null;
    }, 3200);
  }, []);

  const [selectableFaceCount, setSelectableFaceCount] = useState<number>(0);
  const [modelGeometryVersion, setModelGeometryVersion] = useState<number>(0);
  const [activeCameraView, setActiveCameraView] = useState<'iso' | 'top' | 'front' | 'right'>('iso');

  // Multi-Plate State
  const [plates, setPlates] = useState<PlateConfig[]>(() => [
    createPlateConfig(1, plateType || 'Smooth High Temp Plate'),
  ]);
  const platesRef = useRef(plates);
  platesRef.current = plates;
  const previousPlatesRef = useRef(plates);
  const nextPlateIdRef = useRef(2);
  const moveSelectedToPlateRef = useRef<(plateId: number) => void>(() => {});
  const plateTabListRef = useRef<HTMLDivElement | null>(null);
  const [activePlateId, setActivePlateId] = useState<number>(1);
  activePlateRef.current = activePlateId;
  const activePlate = useMemo(
    () => plates.find((p) => p.id === activePlateId) || plates[0],
    [plates, activePlateId]
  );
  const isPlateLocked = activePlate?.locked ?? false;
  const isPlateLockedRef = useRef<boolean>(false);
  isPlateLockedRef.current = isPlateLocked;
  const effectiveBedType = activePlate?.bedType || plateType || 'Smooth High Temp Plate';

  useEffect(() => {
    const previous = previousPlatesRef.current;
    previousPlatesRef.current = plates;
    const changed = plates.some((plate) => {
      const old = previous.find((candidate) => candidate.id === plate.id);
      return old && (old.name !== plate.name ||
        JSON.stringify(getPlateSliceSettings(old)) !== JSON.stringify(getPlateSliceSettings(plate)));
    });
    // Locks, selection and empty plate creation only refresh metadata.
    notifyScene(changed);
  }, [plates, notifyScene]);

  useEffect(() => {
    if (!plateType) return;
    setPlates((prev) =>
      prev.map((p) => (p.id === activePlateId ? { ...p, bedType: plateType } : p))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plateType]);

  const [isEditingPlateName, setIsEditingPlateName] = useState<boolean>(false);
  const [plateNameDraft, setPlateNameDraft] = useState<string>('Plate 1');
  const [plateSettingsDraft, setPlateSettingsDraft] = useState<PlateConfig | null>(null);

  const activeToolRef = useRef(effectiveActiveTool);
  activeToolRef.current = effectiveActiveTool;

  const [showPlateSettings, setShowPlateSettings] = useState<boolean>(false);
  const [showHandyMenu, setShowHandyMenu] = useState<boolean>(false);

  // Undo / Redo Stacks
  const [undoStack, setUndoStack] = useState<ModelTransform[]>([]);
  const [redoStack, setRedoStack] = useState<ModelTransform[]>([]);
  const transformBeforeDragRef = useRef<ModelTransform | null>(null);

  const commitTransform = useCallback((next: ModelTransform) => {
    if (interactionLockedRef.current || isPlateLockedRef.current) return;
    const prev = transformRef.current;
    setUndoStack((s) => [...s.slice(-29), prev]);
    setRedoStack([]);
    if (onTransformChangeRef.current) {
      onTransformChangeRef.current(next);
    }
  }, []);

  const handleUndo = useCallback(() => {
    if (interactionLockedRef.current || isPlateLockedRef.current) return;
    setUndoStack((s) => {
      if (s.length === 0) return s;
      const prev = s[s.length - 1];
      setRedoStack((r) => [...r.slice(-29), transformRef.current]);
      if (onTransformChangeRef.current) {
        onTransformChangeRef.current(prev);
      }
      showStatusToast('Undo transform');
      return s.slice(0, -1);
    });
  }, [showStatusToast]);

  const handleRedo = useCallback(() => {
    if (interactionLockedRef.current || isPlateLockedRef.current) return;
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setUndoStack((s) => [...s.slice(-29), transformRef.current]);
      if (onTransformChangeRef.current) {
        onTransformChangeRef.current(next);
      }
      showStatusToast('Redo transform');
      return r.slice(0, -1);
    });
  }, [showStatusToast]);

  // Tool Popover States
  const [arrangeSpacing, setArrangeSpacing] = useState<number>(6.5);
  const [arrangeAutoRotate, setArrangeAutoRotate] = useState<boolean>(true);
  const [arrangeAlignY, setArrangeAlignY] = useState<boolean>(false);
  const [arrangeMultiMaterial, setArrangeMultiMaterial] = useState<boolean>(true);

  const [vlhQuality, setVlhQuality] = useState<number>(0.5);
  const [vlhSmoothRadius, setVlhSmoothRadius] = useState<number>(5);
  const [vlhBins, setVlhBins] = useState<number[]>(() => Array(20).fill(0.2));

  const [cutPlaneZ, setCutPlaneZ] = useState<number>(cutZ || 10);
  const [cutTiltX, setCutTiltX] = useState<number>(0);
  const [cutTiltY, setCutTiltY] = useState<number>(0);
  const [cutMode, setCutMode] = useState<'Planar' | 'Dovetail'>('Planar');
  const [cutKeepUpper, setCutKeepUpper] = useState<boolean>(true);
  const [cutKeepLower, setCutKeepLower] = useState<boolean>(true);
  const [cutPlaceOnBed, setCutPlaceOnBed] = useState<boolean>(true);

  const [supportPaintMode, setSupportPaintMode] = useState<'Enforcer' | 'Blocker' | 'Eraser'>('Enforcer');
  const [supportToolType, setSupportToolType] = useState<'Circle' | 'Sphere' | 'Triangle' | 'Fill'>('Circle');
  const [supportPenSize, setSupportPenSize] = useState<number>(5);
  const [supportOverhangAngle, setSupportOverhangAngle] = useState<number>(45);

  const [seamPaintMode, setSeamPaintMode] = useState<'Seam Enforcer' | 'Seam Blocker' | 'Eraser'>('Seam Enforcer');
  const [seamToolType, setSeamToolType] = useState<'Circle' | 'Sphere' | 'Vertical'>('Circle');
  const [seamPenSize, setSeamPenSize] = useState<number>(4);

  const [colorToolType, setColorToolType] = useState<'Circle' | 'Sphere' | 'Triangle' | 'Height range' | 'Fill'>('Circle');
  const [colorPenSize, setColorPenSize] = useState<number>(5);
  const availableColorSlots = useMemo<FilamentSlotInfo[]>(() => {
    if (filamentSlots && filamentSlots.length > 0) return filamentSlots;
    return [
      { id: 1, color: filamentColor || '#009688', type: 'PLA', name: 'Slot 1' },
      { id: 2, color: '#ef4444', type: 'PLA', name: 'Slot 2' },
      { id: 3, color: '#3b82f6', type: 'PLA', name: 'Slot 3' },
      { id: 4, color: '#f59e0b', type: 'PLA', name: 'Slot 4' },
    ];
  }, [filamentSlots, filamentColor]);
  const [activePaintColor, setActivePaintColor] = useState<string>(filamentColor || '#009688');

  const [textShapeText, setTextShapeText] = useState<string>('SmartPrint');
  const [textShapeFont, setTextShapeFont] = useState<string>('Sans');
  const [textShapeHeight, setTextShapeHeight] = useState<number>(10);
  const [textShapeDepth, setTextShapeDepth] = useState<number>(2);
  const [textShapeBold, setTextShapeBold] = useState<boolean>(true);
  const [textShapeItalic, setTextShapeItalic] = useState<boolean>(false);
  const [textShapeOp, setTextShapeOp] = useState<'Join' | 'Cut' | 'Modifier'>('Join');

  const [assemblyAlignMode, setAssemblyAlignMode] = useState<'Face-to-Face' | 'Point-to-Point'>('Face-to-Face');
  const [assemblyExplodeDist, setAssemblyExplodeDist] = useState<number>(0);

  const [brimEarDiameter, setBrimEarDiameter] = useState<number>(10);
  const [brimMaxCornerAngle, setBrimMaxCornerAngle] = useState<number>(120);

  const [booleanOp, setBooleanOp] = useState<'Union' | 'Difference' | 'Intersection'>('Union');
  const [booleanDeleteInput, setBooleanDeleteInput] = useState<boolean>(true);

  // Measure Tool State
  const [measureFilter, setMeasureFilter] = useState<MeasureFilter>('auto');
  const [measureSel1, setMeasureSel1] = useState<MeasuredFeature | null>(null);
  const [measureSel2, setMeasureSel2] = useState<MeasuredFeature | null>(null);
  const [measureScaleInput, setMeasureScaleInput] = useState<string>('');
  const [isShiftPointMode, setIsShiftPointMode] = useState<boolean>(false);
  const [hoveredMeasureUid, setHoveredMeasureUid] = useState<string | null>(null);
  const [measureLabelPos, setMeasureLabelPos] = useState<{
    x: number;
    y: number;
    valueMm: number;
    kind: 'radius' | 'edge' | 'distance';
  } | null>(null);
  const [editingLabelScale, setEditingLabelScale] = useState<boolean>(false);
  const [floatingScaleInput, setFloatingScaleInput] = useState<string>('');

  // Context Menu State
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    target: 'model' | 'plate';
  } | null>(null);

  // Refs synced for imperative Three.js event listeners
  const paintSettingsRef = useRef({
    supportPaintMode,
    supportPenSize,
    seamPaintMode,
    seamPenSize,
    activePaintColor,
    colorPenSize,
    brimEarDiameter,
  });
  paintSettingsRef.current = {
    supportPaintMode,
    supportPenSize,
    seamPaintMode,
    seamPenSize,
    activePaintColor,
    colorPenSize,
    brimEarDiameter,
  };
  const measureFilterRef = useRef<MeasureFilter>(measureFilter);
  measureFilterRef.current = measureFilter;
  const measureSel1Ref = useRef<MeasuredFeature | null>(measureSel1);
  measureSel1Ref.current = measureSel1;
  const measureSel2Ref = useRef<MeasuredFeature | null>(measureSel2);
  measureSel2Ref.current = measureSel2;
  const isShiftPointModeRef = useRef<boolean>(isShiftPointMode);
  isShiftPointModeRef.current = isShiftPointMode;
  const hoveredMeasureUidRef = useRef<string | null>(hoveredMeasureUid);
  hoveredMeasureUidRef.current = hoveredMeasureUid;
  const editingLabelScaleRef = useRef<boolean>(editingLabelScale);
  editingLabelScaleRef.current = editingLabelScale;

  // 3D Projected Screen Positions for Plate Buttons and Badge
  const [plateUiPos, setPlateUiPos] = useState<{
    badge: { x: number; y: number };
    buttons: Array<{ x: number; y: number }>;
  } | null>(null);

  // Object Info Card
  const [showObjectCard, setShowObjectCard] = useState<boolean>(true);
  const [isObjectMinimized, setIsObjectMinimized] = useState<boolean>(false);

  // Scale uniform toggle
  const [uniformScale, setUniformScale] = useState<boolean>(true);

  const bedX = bedDimensions.x || 250;
  const bedY = bedDimensions.y || 210;
  const bedZ = bedDimensions.z || 210;
  const bedCenterX = bedX / 2;
  const bedCenterY = bedY / 2;

  // --------------------------------------------------------------------------
  // Selection Brackets (8 White Corner Brackets) & Drop Shadow Footprint
  // --------------------------------------------------------------------------
  const updateSelectionBrackets = useCallback((mesh: THREE.Mesh | null) => {
    if (!mesh || !mesh.geometry || !mesh.visible) {
      if (selectionBracketsRef.current) selectionBracketsRef.current.visible = false;
      if (footprintMeshRef.current) footprintMeshRef.current.visible = false;
      return;
    }

    mesh.updateMatrixWorld(true);
    const bbox = computeMeshWorldBox(mesh);
    if (bbox.isEmpty()) return;

    // Add 0.5mm padding
    const pad = 0.5;
    const minX = bbox.min.x - pad;
    const maxX = bbox.max.x + pad;
    const minY = Math.max(0.01, bbox.min.y);
    const maxY = bbox.max.y + pad;
    const minZ = bbox.min.z - pad;
    const maxZ = bbox.max.z + pad;

    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const L = Math.min(6, dx * 0.25, dy * 0.25, dz * 0.25);

    const positions: number[] = [];
    const corners = [
      [minX, minY, minZ],
      [maxX, minY, minZ],
      [minX, maxY, minZ],
      [maxX, maxY, minZ],
      [minX, minY, maxZ],
      [maxX, minY, maxZ],
      [minX, maxY, maxZ],
      [maxX, maxY, maxZ],
    ];

    for (const [cx, cy, cz] of corners) {
      const sx = cx === minX ? 1 : -1;
      const sy = cy === minY ? 1 : -1;
      const sz = cz === minZ ? 1 : -1;

      // X arm
      positions.push(cx, cy, cz, cx + sx * L, cy, cz);
      // Y arm
      positions.push(cx, cy, cz, cx, cy + sy * L, cz);
      // Z arm
      positions.push(cx, cy, cz, cx, cy, cz + sz * L);
    }

    if (!selectionBracketsRef.current && sceneRef.current) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xffffff,
        linewidth: 2,
        depthTest: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      lines.renderOrder = 999;
      sceneRef.current.add(lines);
      selectionBracketsRef.current = lines;
    } else if (selectionBracketsRef.current) {
      const geo = selectionBracketsRef.current.geometry;
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.attributes.position.needsUpdate = true;
      selectionBracketsRef.current.visible = true;
    }

    // Footprint translucent shadow on bed surface (y = 0.12)
    if (!footprintMeshRef.current && sceneRef.current) {
      const fpGeo = new THREE.PlaneGeometry(1, 1);
      fpGeo.rotateX(-Math.PI / 2);
      const fpMat = new THREE.MeshBasicMaterial({
        color: 0x111827,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      });
      const fpMesh = new THREE.Mesh(fpGeo, fpMat);
      fpMesh.position.set((minX + maxX) / 2, 0.12, (minZ + maxZ) / 2);
      fpMesh.scale.set(dx, 1, dz);
      sceneRef.current.add(fpMesh);
      footprintMeshRef.current = fpMesh;
    } else if (footprintMeshRef.current) {
      footprintMeshRef.current.position.set((minX + maxX) / 2, 0.12, (minZ + maxZ) / 2);
      footprintMeshRef.current.scale.set(dx, 1, dz);
      footprintMeshRef.current.visible = true;
    }
  }, []);

  const applyTransformToMesh = useCallback(
    (mesh: THREE.Mesh, t: ModelTransform) => {
      mesh.position.set(
        bedCenterX + (t.position.x || 0),
        0,
        bedCenterY + (t.position.y || 0)
      );

      mesh.rotation.set(
        THREE.MathUtils.degToRad(t.rotation.x || 0),
        THREE.MathUtils.degToRad(t.rotation.y || 0),
        THREE.MathUtils.degToRad(t.rotation.z || 0)
      );

      applyPrinterScale(mesh, t.scale);

      mesh.updateMatrixWorld(true);
      const rotatedBox = computeMeshWorldBox(mesh);
      const groundOffset = isFinite(rotatedBox.min.y) ? -rotatedBox.min.y : 0;
      groundedOffsetRef.current = groundOffset;
      if (isFinite(rotatedBox.min.y)) {
        mesh.position.y = groundOffset + (t.position.z || 0);
        mesh.updateMatrixWorld(true);
      }

      mesh.userData.modelTransform = structuredClone(t);
      updateSelectionBrackets(mesh);
    },
    [bedCenterX, bedCenterY, updateSelectionBrackets]
  );

  const setInteractionLocked = useCallback((locked: boolean) => {
    if (interactionLockedRef.current === locked) return;
    interactionLockedRef.current = locked;
    if (locked) cancelInteractionRef.current();
    if (transformControlsRef.current) {
      transformControlsRef.current.enabled = !locked && !isPlateLockedRef.current;
    }
    needsRenderRef.current = true;
  }, []);

  const clearFaceOverlay = useCallback(() => {
    hoveredFaceMeshRef.current = null;
    const group = faceOverlayGroupRef.current;
    if (group) {
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material?.dispose();
          }
        }
      });
      if (group.parent) {
        group.parent.remove(group);
      }
      faceOverlayGroupRef.current = null;
    }
    setSelectableFaceCount(0);
    if (rendererRef.current) {
      rendererRef.current.domElement.style.cursor = 'default';
    }
    needsRenderRef.current = true;
  }, []);

  const isSameMeasuredFeature = useCallback((a: MeasuredFeature, b: MeasuredFeature) => {
    if (a.uid === b.uid) return true;
    if (a.uid.startsWith('cyl-gen-') && b.uid.startsWith('cyl-gen-') && a.point.distanceTo(b.point) < 1.5) {
      return true;
    }
    return false;
  }, []);

  const getCircleRadiusRimPoint = useCallback(
    (feat: MeasuredFeature, cameraPos: THREE.Vector3): THREE.Vector3 => {
      const n = (feat.normal || new THREE.Vector3(0, 1, 0)).clone().normalize();
      const viewDir = new THREE.Vector3().subVectors(cameraPos, feat.point);
      let side = new THREE.Vector3().crossVectors(n, viewDir);
      if (side.lengthSq() < 1e-6) {
        const ref = Math.abs(n.x) < 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
        side = new THREE.Vector3().crossVectors(n, ref);
      }
      side.normalize();

      if (feat.circlePoints && feat.circlePoints.length >= 3) {
        let bestPt = feat.circlePoints[0];
        let bestDot = -Infinity;
        for (let i = 0; i < feat.circlePoints.length; i++) {
          const d = new THREE.Vector3().subVectors(feat.circlePoints[i], feat.point).dot(side);
          if (d > bestDot) {
            bestDot = d;
            bestPt = feat.circlePoints[i];
          }
        }
        return bestPt.clone();
      }
      return feat.point.clone().addScaledVector(side, feat.radius || 5);
    },
    []
  );

  const addDoubleArrow3D = useCallback(
    (
      parent: THREE.Group,
      from: THREE.Vector3,
      to: THREE.Vector3,
      colorHex: number,
      cameraDist: number,
      renderOrder: number
    ) => {
      const diff = new THREE.Vector3().subVectors(to, from);
      const dist = diff.length();
      if (dist < 1e-4) return;
      const dir = diff.clone().divideScalar(dist);
      const upVec = new THREE.Vector3(0, 1, 0);

      const coneH = Math.min(Math.max(1.2, cameraDist * 0.016), dist * 0.36);
      const coneR = coneH * 0.42;
      const shaftR = Math.max(0.22, coneR * 0.32);
      const shaftLen = Math.max(0.05, dist - coneH * 1.4);

      const mat = new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false });
      const mid = from.clone().add(to).multiplyScalar(0.5);
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftLen, 12), mat);
      shaft.position.copy(mid);
      shaft.quaternion.setFromUnitVectors(upVec, dir);
      shaft.renderOrder = renderOrder;
      parent.add(shaft);

      const cone1 = new THREE.Mesh(new THREE.ConeGeometry(coneR, coneH, 14), mat.clone());
      cone1.position.copy(from).addScaledVector(dir, coneH * 0.5);
      cone1.quaternion.setFromUnitVectors(upVec, dir.clone().negate());
      cone1.renderOrder = renderOrder;
      parent.add(cone1);

      const cone2 = new THREE.Mesh(new THREE.ConeGeometry(coneR, coneH, 14), mat.clone());
      cone2.position.copy(to).addScaledVector(dir, -coneH * 0.5);
      cone2.quaternion.setFromUnitVectors(upVec, dir);
      cone2.renderOrder = renderOrder;
      parent.add(cone2);
    },
    []
  );

  const buildFeatureVisualGroup = useCallback(
    (
      feat: MeasuredFeature,
      meshMatrixWorld: THREE.Matrix4,
      colorHex: number,
      cameraDist: number,
      isSelectedSolo: boolean,
      cameraPos: THREE.Vector3
    ): THREE.Group => {
      const fg = new THREE.Group();
      const tubeR = Math.max(0.28, cameraDist * 0.0022);
      const sphereR = Math.max(0.75, cameraDist * 0.0055);
      const upVec = new THREE.Vector3(0, 1, 0);

      if (feat.type === 'plane') {
        if (feat.planePositions && feat.planePositions.length >= 9) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(feat.planePositions, 3));
          const mat = new THREE.MeshBasicMaterial({
            color: colorHex,
            transparent: true,
            opacity: 0.68,
            side: THREE.DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
            depthWrite: false,
          });
          const planeMesh = new THREE.Mesh(geo, mat);
          meshMatrixWorld.decompose(planeMesh.position, planeMesh.quaternion, planeMesh.scale);
          planeMesh.renderOrder = 15;
          fg.add(planeMesh);
        } else if (feat.normal) {
          const disc = new THREE.Mesh(
            new THREE.CircleGeometry(4.5, 24),
            new THREE.MeshBasicMaterial({
              color: colorHex,
              transparent: true,
              opacity: 0.65,
              side: THREE.DoubleSide,
              depthTest: false,
            })
          );
          disc.position.copy(feat.point);
          disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), feat.normal.clone().normalize());
          disc.renderOrder = 15;
          fg.add(disc);
        }
        return fg;
      }

      if (feat.type === 'edge' && feat.startPoint && feat.endPoint) {
        const diff = new THREE.Vector3().subVectors(feat.endPoint, feat.startPoint);
        const len = diff.length();
        if (len > 1e-4) {
          const dir = diff.clone().divideScalar(len);
          const mid = feat.startPoint.clone().add(feat.endPoint).multiplyScalar(0.5);
          const tubeMat = new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false });
          const cyl = new THREE.Mesh(new THREE.CylinderGeometry(tubeR, tubeR, len, 14), tubeMat);
          cyl.position.copy(mid);
          cyl.quaternion.setFromUnitVectors(upVec, dir);
          cyl.renderOrder = 20;
          fg.add(cyl);

          const capGeo = new THREE.SphereGeometry(tubeR * 1.15, 10, 8);
          const cap1 = new THREE.Mesh(capGeo, tubeMat.clone());
          cap1.position.copy(feat.startPoint);
          cap1.renderOrder = 20;
          fg.add(cap1);
          const cap2 = new THREE.Mesh(capGeo.clone(), tubeMat.clone());
          cap2.position.copy(feat.endPoint);
          cap2.renderOrder = 20;
          fg.add(cap2);
        }
        return fg;
      }

      if (feat.type === 'circle') {
        if (feat.circlePoints && feat.circlePoints.length >= 3) {
          const curve = new THREE.CatmullRomCurve3(feat.circlePoints, true);
          const tubeGeo = new THREE.TubeGeometry(
            curve,
            Math.max(36, feat.circlePoints.length * 2),
            tubeR,
            10,
            true
          );
          const tubeMesh = new THREE.Mesh(
            tubeGeo,
            new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false })
          );
          tubeMesh.renderOrder = 20;
          fg.add(tubeMesh);
        } else if (feat.radius) {
          const ringGeo = new THREE.RingGeometry(
            Math.max(0.2, feat.radius - tubeR),
            feat.radius + tubeR,
            36
          );
          const ring = new THREE.Mesh(
            ringGeo,
            new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, depthTest: false })
          );
          ring.position.copy(feat.point);
          if (feat.normal) {
            ring.quaternion.setFromUnitVectors(
              new THREE.Vector3(0, 0, 1),
              feat.normal.clone().normalize()
            );
          }
          ring.renderOrder = 20;
          fg.add(ring);
        }

        // Neutral gray center snap sphere
        const centerSphere = new THREE.Mesh(
          new THREE.SphereGeometry(sphereR * 0.9, 14, 12),
          new THREE.MeshBasicMaterial({ color: 0x888c94, depthTest: false })
        );
        centerSphere.position.copy(feat.point);
        centerSphere.renderOrder = 22;
        fg.add(centerSphere);

        if (isSelectedSolo && feat.radius) {
          const rimPt = getCircleRadiusRimPoint(feat, cameraPos);
          addDoubleArrow3D(fg, feat.point, rimPt, 0xffffff, cameraDist, 25);
        }
        return fg;
      }

      // Point (including Circle Center)
      const ptSphere = new THREE.Mesh(
        new THREE.SphereGeometry(sphereR, 16, 12),
        new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false })
      );
      ptSphere.position.copy(feat.point);
      ptSphere.renderOrder = 22;
      fg.add(ptSphere);

      const halo = new THREE.Mesh(
        new THREE.RingGeometry(sphereR * 1.15, sphereR * 1.55, 24),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          side: THREE.DoubleSide,
          depthTest: false,
        })
      );
      halo.position.copy(feat.point);
      if (feat.normal) {
        halo.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 0, 1),
          feat.normal.clone().normalize()
        );
      } else {
        halo.lookAt(cameraPos);
      }
      halo.renderOrder = 21;
      fg.add(halo);
      return fg;
    },
    [addDoubleArrow3D, getCircleRadiusRimPoint]
  );

  const updateMeasureLabelPos = useCallback(
    (s1: MeasuredFeature | null, s2: MeasuredFeature | null) => {
      const camera = cameraRef.current;
      const renderer = rendererRef.current;
      if (!camera || !renderer || activeToolRef.current !== 'measure' || !s1) {
        setMeasureLabelPos(null);
        return;
      }
      const w = renderer.domElement.clientWidth;
      const h = renderer.domElement.clientHeight;
      if (!w || !h) {
        setMeasureLabelPos(null);
        return;
      }

      let mid3D: THREE.Vector3 | null = null;
      let valueMm = 0;
      let kind: 'radius' | 'edge' | 'distance' = 'distance';

      if (s1 && s2) {
        const res = computePrusaMeasurement(s1, s2);
        mid3D = res.anchorA.clone().add(res.anchorB).multiplyScalar(0.5);
        valueMm = res.directDistance;
        kind = 'distance';
      } else if (s1.type === 'circle' && s1.radius != null) {
        const rimPt = getCircleRadiusRimPoint(s1, camera.position);
        mid3D = s1.point.clone().add(rimPt).multiplyScalar(0.5);
        valueMm = s1.radius;
        kind = 'radius';
      } else if (s1.type === 'edge' && s1.startPoint && s1.endPoint && s1.length != null) {
        mid3D = s1.startPoint.clone().add(s1.endPoint).multiplyScalar(0.5);
        valueMm = s1.length;
        kind = 'edge';
      }

      if (!mid3D) {
        setMeasureLabelPos(null);
        return;
      }

      const ndc = mid3D.clone().project(camera);
      if (ndc.z < -1 || ndc.z > 1) {
        setMeasureLabelPos(null);
        return;
      }
      const x = Math.max(70, Math.min(w - 90, ((ndc.x + 1) * w) / 2));
      const y = Math.max(48, Math.min(h - 48, ((-ndc.y + 1) * h) / 2));
      setMeasureLabelPos({ x, y, valueMm, kind });
    },
    [getCircleRadiusRimPoint]
  );

  const clearAllOverlays = useCallback(() => {
    disposeGroupChildren(paintOverlayGroupRef.current);
    disposeGroupChildren(textOverlayGroupRef.current);
    disposeGroupChildren(brimEarsGroupRef.current);
    disposeGroupChildren(measureHoverGroupRef.current);
    disposeGroupChildren(measureSelectionGroupRef.current);
    if (cutPlaneMeshRef.current) {
      cutPlaneMeshRef.current.visible = false;
    }
    setMeasureSel1(null);
    setMeasureSel2(null);
    setMeasureLabelPos(null);
    setEditingLabelScale(false);
    setHoveredMeasureUid(null);
    needsRenderRef.current = true;
  }, []);

  // Build 3D Measure Selection Markers + Dimension Arrow + RGB Orthogonal Delta Legs
  const rebuildMeasureSelectionOverlay = useCallback(
    (s1: MeasuredFeature | null, s2: MeasuredFeature | null) => {
      const group = measureSelectionGroupRef.current;
      if (!group) return;
      disposeGroupChildren(group);

      const camera = cameraRef.current;
      const mesh = modelMeshRef.current;
      const meshMat = mesh ? mesh.matrixWorld : new THREE.Matrix4();
      const camPos = camera ? camera.position : new THREE.Vector3(250, 250, 250);
      const refPt = s1?.point || s2?.point || new THREE.Vector3(bedCenterX, 0, bedCenterY);
      const camDist = camera ? camera.position.distanceTo(refPt) : 250;

      if (s1) {
        group.add(buildFeatureVisualGroup(s1, meshMat, 0x38f0f0, camDist, !s2, camPos));
      }
      if (s2) {
        group.add(buildFeatureVisualGroup(s2, meshMat, 0xe848d8, camDist, false, camPos));
      }

      if (s1 && s2) {
        const res = computePrusaMeasurement(s1, s2);
        const p1 = res.anchorA;
        const p2 = res.anchorB;

        if (res.directDistance > 0.001) {
          addDoubleArrow3D(group, p1, p2, 0xffffff, camDist, 25);
        }

        // Subtle dashed RGB orthogonal delta legs: ΔX (Red), ΔY (Green, Three.js Z), ΔZ (Blue, Three.js Y)
        const cX = new THREE.Vector3(p2.x, p1.y, p1.z);
        const cY = new THREE.Vector3(p2.x, p1.y, p2.z);

        const addDashedLeg = (a: THREE.Vector3, b: THREE.Vector3, hex: number) => {
          if (a.distanceToSquared(b) < 1e-6) return;
          const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
          const line = new THREE.Line(
            lineGeo,
            new THREE.LineDashedMaterial({
              color: hex,
              dashSize: 2.5,
              gapSize: 1.5,
              transparent: true,
              opacity: 0.85,
              depthTest: false,
            })
          );
          line.computeLineDistances();
          line.renderOrder = 23;
          group.add(line);
        };

        addDashedLeg(p1, cX, 0xef4444);
        addDashedLeg(cX, cY, 0x22c55e);
        addDashedLeg(cY, p2, 0x3b82f6);
      }

      updateMeasureLabelPos(s1, s2);
      needsRenderRef.current = true;
    },
    [addDoubleArrow3D, bedCenterX, bedCenterY, buildFeatureVisualGroup, updateMeasureLabelPos]
  );

  // --------------------------------------------------------------------------
  // Update 2D Screen Anchors for Plate Buttons, Badge & Floating Measure Label
  // --------------------------------------------------------------------------
  const updatePlateAnchors = useCallback(() => {
    const camera = cameraRef.current;
    const renderer = rendererRef.current;
    if (!camera || !renderer) return;
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    if (!w || !h) return;

    const project = (v: THREE.Vector3) => {
      const p = v.clone().project(camera);
      return {
        x: ((p.x + 1) * w) / 2,
        y: ((-p.y + 1) * h) / 2,
      };
    };

    const badge3D = new THREE.Vector3(bedX + 10, 0.1, bedY + 4);
    const badge2D = project(badge3D);

    const buttonCoords: Array<{ x: number; y: number }> = [];
    for (let idx = 0; idx < 6; idx++) {
      const pt3D = new THREE.Vector3(bedX + 12, 0, bedY - 20 - idx * 24);
      const pt2D = project(pt3D);
      buttonCoords.push({
        x: Math.max(10, Math.min(w - 30, pt2D.x)),
        y: Math.max(10, Math.min(h - 30, pt2D.y)),
      });
    }

    setPlateUiPos({
      badge: {
        x: Math.max(20, Math.min(w - 50, badge2D.x)),
        y: Math.max(20, Math.min(h - 50, badge2D.y)),
      },
      buttons: buttonCoords,
    });

    if (activeToolRef.current === 'measure' && measureSel1Ref.current) {
      updateMeasureLabelPos(measureSel1Ref.current, measureSel2Ref.current);
    }
  }, [bedX, bedY, updateMeasureLabelPos]);

  // --------------------------------------------------------------------------
  // Procedural Build Plate Grid, Bed-Type Styling & Calibration Lines
  // --------------------------------------------------------------------------
  const drawProceduralBed = useCallback(
    (ctx: CanvasRenderingContext2D, wPx: number, hPx: number, widthMm: number,
      depthMm: number, bType: string = 'Smooth High Temp Plate') => {
      drawBuildPlateTexture(ctx, wPx, hPx, widthMm, depthMm, bType);
    },
    []
  );

  const createProceduralBedTexture = useCallback(
    (widthMm: number, depthMm: number, bType: string = 'Smooth High Temp Plate'): THREE.CanvasTexture => {
      const wPx = Math.max(500, Math.round(widthMm * 10));
      const hPx = Math.max(500, Math.round(depthMm * 10));
      const canvas = document.createElement('canvas');
      canvas.width = wPx;
      canvas.height = hPx;
      const ctx = canvas.getContext('2d')!;
      drawProceduralBed(ctx, wPx, hPx, widthMm, depthMm, bType);

      const texture = new THREE.CanvasTexture(canvas);
      texture.generateMipmaps = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      return texture;
    },
    [drawProceduralBed]
  );

  // --------------------------------------------------------------------------
  // 1. One-Time WebGL Context, Camera & Synchronous Bed Setup
  // --------------------------------------------------------------------------
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    // Scene with Skin Viewport Tone Background
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(viewportBgHexRef.current);
    sceneRef.current = scene;

    // Camera: Isometric View matching real OrcaSlicer (Front slopes down-right, Right slopes up-right)
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.5, 3000);
    camera.position.set(bedCenterX + 275, 295, bedCenterY + 275);
    camera.lookAt(bedCenterX, 0, bedCenterY);
    cameraRef.current = camera;

    // High performance WebGLRenderer with on-demand rendering & optimized PCFShadowMap
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    rendererRef.current = renderer;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // OrbitControls: Left rotate, Middle zoom, Right pan (OrcaSlicer standard)
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.12;
    orbit.zoomSpeed = 1.2;
    orbit.screenSpacePanning = true;
    orbit.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    };
    orbit.target.set(bedCenterX, 0, bedCenterY);
    orbit.maxDistance = 1800;
    orbit.minDistance = 20;
    orbitControlsRef.current = orbit;

    // TransformControls (Gizmos)
    const tControls = new TransformControls(camera, renderer.domElement);
    tControls.size = 0.85;
    tControls.enabled = !interactionLockedRef.current && !isPlateLockedRef.current;
    tControls.addEventListener('dragging-changed', (event) => {
      if (interactionLockedRef.current) return;
      orbit.enabled = !event.value;
      if (event.value) {
        transformBeforeDragRef.current = transformRef.current;
      } else if (transformBeforeDragRef.current) {
        const before = transformBeforeDragRef.current;
        transformBeforeDragRef.current = null;
        if (JSON.stringify(before) !== JSON.stringify(transformRef.current)) {
          setUndoStack((s) => [...s.slice(-29), before]);
          setRedoStack([]);
        }
      }
      needsRenderRef.current = true;
    });

    let pendingTransformRaf: number | null = null;
    tControls.addEventListener('change', () => {
      if (interactionLockedRef.current) return;
      needsRenderRef.current = true;
      if (rendererRef.current) {
        rendererRef.current.shadowMap.needsUpdate = true;
      }
      const mesh = modelMeshRef.current;
      if (!mesh) return;
      updateSelectionBrackets(mesh);
      if (pendingTransformRaf !== null) return;
      pendingTransformRaf = requestAnimationFrame(() => {
        pendingTransformRaf = null;
        if (interactionLockedRef.current) return;
        if (onTransformChangeRef.current && modelMeshRef.current) {
          const m = modelMeshRef.current;
          const posX = m.position.x - bedCenterX;
          const posY = m.position.z - bedCenterY;
          const posZ =
            tControls.getMode() === 'translate'
              ? m.position.y - groundedOffsetRef.current
              : (transformRef.current.position.z || 0);
          const newT = {
            position: {
              x: Math.round(posX * 10) / 10,
              y: Math.round(posY * 10) / 10,
              z: Math.round(posZ * 10) / 10,
            },
            rotation: {
              x: Math.round(THREE.MathUtils.radToDeg(m.rotation.x)),
              y: Math.round(THREE.MathUtils.radToDeg(m.rotation.y)),
              z: Math.round(THREE.MathUtils.radToDeg(m.rotation.z)),
            },
            scale: {
              ...readPrinterScale(m),
            },
          };
          m.userData.modelTransform = structuredClone(newT);
          (window as any).__modelTransform = newT;
          onTransformChangeRef.current(newT);
        }
      });
    });

    orbit.addEventListener('change', () => {
      needsRenderRef.current = true;
      updatePlateAnchors();
    });

    const helper = (tControls as any).getHelper ? (tControls as any).getHelper() : tControls;
    scene.add(helper);
    transformControlsRef.current = tControls;

    // Direct Left-Click Raycast Dragging & Tool Interactions
    let isDraggingModel = false;
    let isPainting = false;
    let lastPaintWorldPt: THREE.Vector3 | null = null;
    let toolDownPos: { x: number; y: number } | null = null;
    let rightDownPos: { x: number; y: number } | null = null;
    const bedPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const dragOffset = new THREE.Vector3();
    const raycaster = new THREE.Raycaster();
    const mouseNdc = new THREE.Vector2();

    // Finish a live gesture at its current placement before Slice exports it.
    // Cancel deferred callbacks so pointer-up/RAF cannot edit the exported scene.
    const cancelInteraction = () => {
      const wasTransforming = isDraggingModel || tControls.dragging || transformBeforeDragRef.current !== null || pendingTransformRaf !== null;
      if (pendingTransformRaf !== null) {
        cancelAnimationFrame(pendingTransformRaf);
        pendingTransformRaf = null;
      }
      isDraggingModel = false;
      isPainting = false;
      lastPaintWorldPt = null;
      toolDownPos = null;
      rightDownPos = null;
      tControls.dragging = false;
      tControls.axis = null;
      orbit.enabled = true;
      renderer.domElement.style.cursor = 'default';
      const before = transformBeforeDragRef.current;
      transformBeforeDragRef.current = null;
      const mesh = modelMeshRef.current;
      if (wasTransforming && mesh) {
        const next: ModelTransform = {
          position: { x: mesh.position.x - bedCenterX, y: mesh.position.z - bedCenterY,
            z: tControls.getMode() === 'translate' ? mesh.position.y - groundedOffsetRef.current : transformRef.current.position.z },
          rotation: { x: THREE.MathUtils.radToDeg(mesh.rotation.x), y: THREE.MathUtils.radToDeg(mesh.rotation.y), z: THREE.MathUtils.radToDeg(mesh.rotation.z) },
          scale: readPrinterScale(mesh),
        };
        if (before && JSON.stringify(before) !== JSON.stringify(next)) {
          setUndoStack((s) => [...s.slice(-29), before]);
          setRedoStack([]);
        }
        transformRef.current = next;
        applyTransformToMesh(mesh, next);
        (window as any).__modelTransform = next;
        onTransformChangeRef.current?.(next);
        notifyScene(false);
      }
      needsRenderRef.current = true;
    };
    cancelInteractionRef.current = cancelInteraction;

    const updateNdc = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      mouseNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouseNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const restoreHoveredPatch = () => {
      const prev = hoveredFaceMeshRef.current;
      if (prev) {
        const mat = prev.material as THREE.MeshBasicMaterial;
        mat.color.setHex(0xe2e8f0);
        mat.opacity = 0.36;
        mat.needsUpdate = true;
        hoveredFaceMeshRef.current = null;
        needsRenderRef.current = true;
      }
    };

    const raycastFaceTarget = (mesh: THREE.Mesh) => {
      raycaster.setFromCamera(mouseNdc, camera);
      const overlayChildren = faceOverlayGroupRef.current ? faceOverlayGroupRef.current.children : [];
      const patchHits = overlayChildren.length > 0 ? raycaster.intersectObjects(overlayChildren, false) : [];
      const meshHits = raycaster.intersectObject(mesh, false);
      if (
        patchHits.length > 0 &&
        (meshHits.length === 0 || patchHits[0].distance <= meshHits[0].distance + 0.1)
      ) {
        return { patch: patchHits[0].object as THREE.Mesh, meshHit: meshHits[0] || null };
      }
      return { patch: null, meshHit: meshHits[0] || null };
    };

    const updateMeasureHoverIndicator = (
      feat: MeasuredFeature | null,
      meshMatrixWorld?: THREE.Matrix4,
      isHoveringSelected = false
    ) => {
      const hoverGroup = measureHoverGroupRef.current;
      if (!hoverGroup) return;
      disposeGroupChildren(hoverGroup);
      if (!feat) {
        if (hoveredMeasureUidRef.current !== null) {
          setHoveredMeasureUid(null);
        }
        needsRenderRef.current = true;
        return;
      }

      const nextUid = isHoveringSelected ? feat.uid : null;
      if (hoveredMeasureUidRef.current !== nextUid) {
        setHoveredMeasureUid(nextUid);
      }

      // If hovering an already-selected feature, show bright green-tinted indicator so unselect is obvious
      const hoverColor = isHoveringSelected ? 0x4ade80 : 0x22e066;
      const camDist = camera.position.distanceTo(feat.point);
      hoverGroup.add(
        buildFeatureVisualGroup(
          feat,
          meshMatrixWorld || new THREE.Matrix4(),
          hoverColor,
          camDist,
          false,
          camera.position
        )
      );
      needsRenderRef.current = true;
    };

    const applyPaintAtHit = (mesh: THREE.Mesh, hit: THREE.Intersection, shiftKey: boolean) => {
      const paintGroup = paintOverlayGroupRef.current;
      if (!paintGroup) return;

      const tool = activeToolRef.current;
      const cfg = paintSettingsRef.current;
      let category: 'support' | 'seam' | 'color' = 'support';
      let mode = '';
      let penSize = 5;
      let colorHex = 0x22c55e;

      if (tool === 'supportPainting') {
        category = 'support';
        mode = shiftKey ? 'Blocker' : cfg.supportPaintMode;
        penSize = cfg.supportPenSize;
        colorHex = mode === 'Blocker' ? 0xef4444 : 0x22c55e;
      } else if (tool === 'seamPainting') {
        category = 'seam';
        mode = shiftKey ? 'Seam Blocker' : cfg.seamPaintMode;
        penSize = cfg.seamPenSize;
        colorHex = mode === 'Seam Blocker' ? 0xef4444 : 0x06b6d4;
      } else if (tool === 'colorPainting') {
        category = 'color';
        mode = 'Color';
        penSize = cfg.colorPenSize;
        colorHex = new THREE.Color(cfg.activePaintColor || '#009688').getHex();
      }

      mesh.updateMatrixWorld(true);
      const localPt = mesh.worldToLocal(hit.point.clone());

      if (mode === 'Eraser') {
        const removeRadius = Math.max(1.5, penSize * 0.7);
        const toRemove: THREE.Object3D[] = [];
        for (const child of paintGroup.children) {
          if (child.userData?.paintCategory === category && child.position.distanceTo(localPt) <= removeRadius) {
            toRemove.push(child);
          }
        }
        for (const obj of toRemove) {
          paintGroup.remove(obj);
          if (obj instanceof THREE.Mesh) {
            obj.geometry?.dispose();
            (obj.material as THREE.Material)?.dispose();
          }
        }
        needsRenderRef.current = true;
        return;
      }

      const radius = Math.max(0.6, penSize * 0.35);
      const markerGeo = new THREE.SphereGeometry(radius, 12, 10);
      const markerMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.85,
      });
      const marker = new THREE.Mesh(markerGeo, markerMat);
      marker.position.copy(localPt);
      marker.userData = { paintCategory: category };
      paintGroup.add(marker);
      needsRenderRef.current = true;
    };

    const SPECIAL_NO_DRAG_TOOLS = new Set([
      'layOnFace',
      'measure',
      'cut',
      'supportPainting',
      'seamPainting',
      'colorPainting',
      'brimEars',
    ]);

    const handlePointerDown = (e: PointerEvent) => {
      if (interactionLockedRef.current) return;
      if (!isActiveRef.current || !container.clientWidth || !container.clientHeight) return;
      if (e.button === 2) {
        rightDownPos = { x: e.clientX, y: e.clientY };
        return;
      }
      if (e.button !== 0) return;
      setContextMenu(null);
      if (tControls.axis !== null) return;

      const tool = activeToolRef.current;
      updateNdc(e);
      raycaster.setFromCamera(mouseNdc, camera);
      const objectHits = raycaster.intersectObjects(sceneMeshesRef.current.filter((m) => m.visible), false);
      if (objectHits.length && objectHits[0].object !== modelMeshRef.current) {
        selectMeshRef.current(objectHits[0].object as THREE.Mesh);
      } else if (!objectHits.length && !SPECIAL_NO_DRAG_TOOLS.has(tool)) {
        selectMeshRef.current(null);
        return;
      }
      const mesh = modelMeshRef.current;

      if (SPECIAL_NO_DRAG_TOOLS.has(tool)) {
        toolDownPos = { x: e.clientX, y: e.clientY };
        if (
          (tool === 'supportPainting' || tool === 'seamPainting' || tool === 'colorPainting') &&
          mesh &&
          mesh.visible &&
          !isPlateLockedRef.current
        ) {
          updateNdc(e);
          raycaster.setFromCamera(mouseNdc, camera);
          const hits = raycaster.intersectObject(mesh, false);
          if (hits.length > 0) {
            isPainting = true;
            orbit.enabled = false;
            lastPaintWorldPt = hits[0].point.clone();
            applyPaintAtHit(mesh, hits[0], e.shiftKey);
          }
        }
        return;
      }

      if (!mesh || !mesh.visible || isPlateLockedRef.current) return;

      updateNdc(e);
      raycaster.setFromCamera(mouseNdc, camera);
      const hits = raycaster.intersectObject(mesh, false);
      if (hits.length > 0) {
        isDraggingModel = true;
        orbit.enabled = false;
        transformBeforeDragRef.current = transformRef.current;
        const planeHit = new THREE.Vector3();
        raycaster.ray.intersectPlane(bedPlane, planeHit);
        dragOffset.copy(mesh.position).sub(planeHit);
        dragOffset.y = 0;
        renderer.domElement.style.cursor = 'grabbing';
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (interactionLockedRef.current) return;
      if (!isActiveRef.current || !container.clientWidth || !container.clientHeight) return;
      updateNdc(e);
      const mesh = modelMeshRef.current;
      const tool = activeToolRef.current;

      if (isPainting && mesh && mesh.visible && !isPlateLockedRef.current) {
        raycaster.setFromCamera(mouseNdc, camera);
        const hits = raycaster.intersectObject(mesh, false);
        if (hits.length > 0) {
          const minStep = Math.max(1.2, paintSettingsRef.current.supportPenSize * 0.3);
          if (!lastPaintWorldPt || hits[0].point.distanceTo(lastPaintWorldPt) >= minStep) {
            lastPaintWorldPt = hits[0].point.clone();
            applyPaintAtHit(mesh, hits[0], e.shiftKey);
          }
        }
        renderer.domElement.style.cursor = 'crosshair';
        return;
      }

      if (tool === 'layOnFace' && !isDraggingModel) {
        if (mesh && mesh.visible && !isPlateLockedRef.current && tControls.axis === null) {
          const { patch, meshHit } = raycastFaceTarget(mesh);
          if (patch) {
            if (hoveredFaceMeshRef.current !== patch) {
              restoreHoveredPatch();
              const mat = patch.material as THREE.MeshBasicMaterial;
              mat.color.setHex(0x38bdf8);
              mat.opacity = 0.78;
              mat.needsUpdate = true;
              hoveredFaceMeshRef.current = patch;
              needsRenderRef.current = true;
            }
            renderer.domElement.style.cursor = 'pointer';
          } else {
            restoreHoveredPatch();
            renderer.domElement.style.cursor = meshHit ? 'pointer' : 'default';
          }
        } else {
          restoreHoveredPatch();
          renderer.domElement.style.cursor = 'default';
        }
        return;
      }

      if (tool === 'measure' && !isDraggingModel) {
        if (mesh && mesh.visible) {
          raycaster.setFromCamera(mouseNdc, camera);
          const hits = raycaster.intersectObject(mesh, false);
          if (hits.length > 0) {
            const rect = renderer.domElement.getBoundingClientRect();
            const shiftMode = isShiftPointModeRef.current || e.shiftKey;
            const feat = pickPrusaFeature(
              mesh,
              hits[0],
              camera,
              rect.width || 1,
              rect.height || 1,
              measureFilterRef.current,
              shiftMode
            );
            const s1 = measureSel1Ref.current;
            const s2 = measureSel2Ref.current;
            const isHoveringSel = Boolean(
              (s1 && isSameMeasuredFeature(feat, s1)) || (s2 && isSameMeasuredFeature(feat, s2))
            );
            updateMeasureHoverIndicator(feat, mesh.matrixWorld, isHoveringSel);
            renderer.domElement.style.cursor = 'crosshair';
          } else {
            updateMeasureHoverIndicator(null);
            renderer.domElement.style.cursor = 'default';
          }
        } else {
          updateMeasureHoverIndicator(null);
          renderer.domElement.style.cursor = 'default';
        }
        return;
      }

      if ((tool === 'supportPainting' || tool === 'seamPainting' || tool === 'colorPainting' || tool === 'brimEars') && !isDraggingModel) {
        if (mesh && mesh.visible && !isPlateLockedRef.current) {
          raycaster.setFromCamera(mouseNdc, camera);
          const targetObj = tool === 'brimEars' ? surfacePlaneRef.current : mesh;
          const hits = targetObj ? raycaster.intersectObject(targetObj, false) : [];
          renderer.domElement.style.cursor = hits.length > 0 ? 'crosshair' : 'default';
        } else {
          renderer.domElement.style.cursor = 'default';
        }
        return;
      }

      if (isDraggingModel && mesh) {
        raycaster.setFromCamera(mouseNdc, camera);
        const planeHit = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(bedPlane, planeHit)) {
          const targetX = planeHit.x + dragOffset.x;
          const targetZ = planeHit.z + dragOffset.z;
          mesh.position.x = Math.max(10, Math.min(bedX - 10, targetX));
          mesh.position.z = Math.max(10, Math.min(bedY - 10, targetZ));
          updateSelectionBrackets(mesh);
          needsRenderRef.current = true;

          if (pendingTransformRaf === null) {
            pendingTransformRaf = requestAnimationFrame(() => {
              pendingTransformRaf = null;
              if (interactionLockedRef.current) return;
              if (onTransformChangeRef.current && modelMeshRef.current) {
                const m = modelMeshRef.current;
                const newT = {
                  position: {
                    x: Math.round((m.position.x - bedCenterX) * 10) / 10,
                    y: Math.round((m.position.z - bedCenterY) * 10) / 10,
                    z: transformRef.current.position.z || 0,
                  },
                  rotation: {
                    x: Math.round(THREE.MathUtils.radToDeg(m.rotation.x)),
                    y: Math.round(THREE.MathUtils.radToDeg(m.rotation.y)),
                    z: Math.round(THREE.MathUtils.radToDeg(m.rotation.z)),
                  },
                  scale: {
                    ...readPrinterScale(m),
                  },
                };
                (window as any).__modelTransform = newT;
                onTransformChangeRef.current(newT);
              }
            });
          }
        }
      } else {
        if (mesh && mesh.visible && !isPlateLockedRef.current && tControls.axis === null && !SPECIAL_NO_DRAG_TOOLS.has(tool)) {
          raycaster.setFromCamera(mouseNdc, camera);
          const hits = raycaster.intersectObject(mesh, false);
          renderer.domElement.style.cursor = hits.length > 0 ? 'move' : 'default';
        } else {
          renderer.domElement.style.cursor = 'default';
        }
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (interactionLockedRef.current) return;
      if (!isActiveRef.current || !container.clientWidth || !container.clientHeight) {
        isDraggingModel = false;
        isPainting = false;
        rightDownPos = null;
        orbit.enabled = true;
        return;
      }
      if (e.button === 2 && rightDownPos) {
        const down = rightDownPos;
        rightDownPos = null;
        if (e.type === 'pointerup' && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
          const rect = renderer.domElement.getBoundingClientRect();
          if (
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom
          ) {
            updateNdc(e);
            raycaster.setFromCamera(mouseNdc, camera);
            const mesh = modelMeshRef.current;
            const hitModel = Boolean(mesh && mesh.visible && raycaster.intersectObject(mesh, false).length > 0);
            setContextMenu({
              x: Math.min(rect.width - 200, Math.max(8, e.clientX - rect.left)),
              y: Math.min(rect.height - 260, Math.max(8, e.clientY - rect.top)),
              target: hitModel ? 'model' : 'plate',
            });
          }
        }
        return;
      }

      if (isPainting) {
        isPainting = false;
        lastPaintWorldPt = null;
        orbit.enabled = true;
        needsRenderRef.current = true;
        return;
      }

      const tool = activeToolRef.current;

      if (tool === 'layOnFace' && !isDraggingModel) {
        const downPos = toolDownPos;
        toolDownPos = null;
        if (e.type === 'pointerup' && e.button === 0 && downPos && !isPlateLockedRef.current) {
          const dx = e.clientX - downPos.x;
          const dy = e.clientY - downPos.y;
          if (Math.hypot(dx, dy) < 5) {
            const mesh = modelMeshRef.current;
            if (mesh && mesh.visible) {
              updateNdc(e);
              const { patch, meshHit } = raycastFaceTarget(mesh);
              let localNormal: THREE.Vector3 | null = null;
              if (patch && patch.userData?.localNormal instanceof THREE.Vector3) {
                localNormal = patch.userData.localNormal.clone();
              } else if (meshHit && meshHit.face) {
                localNormal = meshHit.face.normal.clone();
              }

              if (localNormal && localNormal.lengthSq() > 1e-8) {
                mesh.updateMatrixWorld(true);
                const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
                const worldNormal = localNormal.applyMatrix3(normalMatrix).normalize();

                const down = new THREE.Vector3(0, -1, 0);
                const qDelta = new THREE.Quaternion();
                if (worldNormal.dot(down) < -0.9999) {
                  qDelta.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
                } else {
                  qDelta.setFromUnitVectors(worldNormal, down);
                }

                const qNew = qDelta.clone().multiply(mesh.quaternion.clone());
                const euler = new THREE.Euler().setFromQuaternion(qNew, 'XYZ');
                const round1 = (deg: number) => Math.round(deg * 10) / 10 || 0;
                const rotX = round1(THREE.MathUtils.radToDeg(euler.x));
                const rotY = round1(THREE.MathUtils.radToDeg(euler.y));
                const rotZ = round1(THREE.MathUtils.radToDeg(euler.z));

                restoreHoveredPatch();
                const currentT = transformRef.current;
                commitTransform({
                  ...currentT,
                  rotation: { x: rotX, y: rotY, z: rotZ },
                  position: { ...currentT.position, z: 0 },
                });
                needsRenderRef.current = true;
              }
            }
          }
        }
        return;
      }

      if (tool === 'measure' && !isDraggingModel) {
        const downPos = toolDownPos;
        toolDownPos = null;
        if (e.type === 'pointerup' && e.button === 0 && downPos) {
          const dx = e.clientX - downPos.x;
          const dy = e.clientY - downPos.y;
          if (Math.hypot(dx, dy) < 5) {
            const mesh = modelMeshRef.current;
            if (mesh && mesh.visible) {
              updateNdc(e);
              raycaster.setFromCamera(mouseNdc, camera);
              const hits = raycaster.intersectObject(mesh, false);
              if (hits.length > 0) {
                const rect = renderer.domElement.getBoundingClientRect();
                const shiftMode = isShiftPointModeRef.current || e.shiftKey;
                const feat = pickPrusaFeature(
                  mesh,
                  hits[0],
                  camera,
                  rect.width || 1,
                  rect.height || 1,
                  measureFilterRef.current,
                  shiftMode
                );
                const s1 = measureSel1Ref.current;
                const s2 = measureSel2Ref.current;
                setEditingLabelScale(false);

                // Click an already-selected feature to unselect it
                if (s1 && isSameMeasuredFeature(feat, s1)) {
                  if (s2) {
                    setMeasureSel1(s2);
                    setMeasureSel2(null);
                    rebuildMeasureSelectionOverlay(s2, null);
                  } else {
                    setMeasureSel1(null);
                    rebuildMeasureSelectionOverlay(null, null);
                  }
                  setHoveredMeasureUid(null);
                } else if (s2 && isSameMeasuredFeature(feat, s2)) {
                  setMeasureSel2(null);
                  rebuildMeasureSelectionOverlay(s1, null);
                  setHoveredMeasureUid(null);
                } else if (!s1 || (s1 && s2)) {
                  setMeasureSel1(feat);
                  setMeasureSel2(null);
                  rebuildMeasureSelectionOverlay(feat, null);
                } else {
                  setMeasureSel2(feat);
                  rebuildMeasureSelectionOverlay(s1, feat);
                }
              }
            }
          }
        }
        return;
      }

      if (tool === 'brimEars' && !isDraggingModel) {
        const downPos = toolDownPos;
        toolDownPos = null;
        if (e.type === 'pointerup' && e.button === 0 && downPos && !isPlateLockedRef.current) {
          const dx = e.clientX - downPos.x;
          const dy = e.clientY - downPos.y;
          if (Math.hypot(dx, dy) < 5 && surfacePlaneRef.current && brimEarsGroupRef.current) {
            updateNdc(e);
            raycaster.setFromCamera(mouseNdc, camera);
            const hits = raycaster.intersectObject(surfacePlaneRef.current, false);
            if (hits.length > 0) {
              const radius = Math.max(2, paintSettingsRef.current.brimEarDiameter / 2);
              const earGeo = new THREE.CylinderGeometry(radius, radius, 0.2, 24);
              const earMat = new THREE.MeshStandardMaterial({
                color: new THREE.Color(filamentColorRef.current || '#009688'),
                roughness: 0.5,
                transparent: true,
                opacity: 0.85,
              });
              const earMesh = new THREE.Mesh(earGeo, earMat);
              earMesh.position.set(hits[0].point.x, 0.12, hits[0].point.z);
              brimEarsGroupRef.current.add(earMesh);
              needsRenderRef.current = true;
            }
          }
        }
        return;
      }

      if (toolDownPos) {
        toolDownPos = null;
      }

      if (isDraggingModel) {
        isDraggingModel = false;
        orbit.enabled = true;
        renderer.shadowMap.needsUpdate = true;
        needsRenderRef.current = true;
        const mesh = modelMeshRef.current;
        if (mesh && onTransformChangeRef.current) {
          const newT = {
            position: {
              x: Math.round((mesh.position.x - bedCenterX) * 10) / 10,
              y: Math.round((mesh.position.z - bedCenterY) * 10) / 10,
              z: transformRef.current.position.z || 0,
            },
            rotation: {
              x: Math.round(THREE.MathUtils.radToDeg(mesh.rotation.x)),
              y: Math.round(THREE.MathUtils.radToDeg(mesh.rotation.y)),
              z: Math.round(THREE.MathUtils.radToDeg(mesh.rotation.z)),
            },
            scale: {
              ...readPrinterScale(mesh),
            },
          };
          if (transformBeforeDragRef.current) {
            const before = transformBeforeDragRef.current;
            transformBeforeDragRef.current = null;
            if (JSON.stringify(before) !== JSON.stringify(newT)) {
              setUndoStack((s) => [...s.slice(-29), before]);
              setRedoStack([]);
            }
          }
          mesh.userData.modelTransform = structuredClone(newT);
          (window as any).__modelTransform = newT;
          onTransformChangeRef.current(newT);
        }
        updateNdc(e);
        if (mesh && mesh.visible && !isPlateLockedRef.current) {
          raycaster.setFromCamera(mouseNdc, camera);
          const hits = raycaster.intersectObject(mesh, false);
          renderer.domElement.style.cursor = hits.length > 0 ? 'move' : 'default';
        } else {
          renderer.domElement.style.cursor = 'default';
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    // Balanced Studio Lighting
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.8);
    scene.add(ambientLight);

    const hemisphereLight = new THREE.HemisphereLight(0xffffff, 0x9ca3af, 0.65);
    scene.add(hemisphereLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(bedCenterX, 420, bedCenterY + 250);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.left = -bedCenterX - 40;
    keyLight.shadow.camera.right = bedCenterX + 40;
    keyLight.shadow.camera.top = bedCenterY + 40;
    keyLight.shadow.camera.bottom = -bedCenterY - 40;
    keyLight.shadow.camera.near = 50;
    keyLight.shadow.camera.far = 1000;
    keyLight.shadow.camera.updateProjectionMatrix();
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xd1d5db, 0.6);
    fillLight.position.set(-150, 250, -100);
    scene.add(fillLight);

    // =========================================================================
    // BUILDPLATE: PROCEDURAL BASE SLAB + SILKSCREEN PLANE + 3D ORIGIN
    // =========================================================================
    const bedGroup = new THREE.Group();
    scene.add(bedGroup);
    bedGroupRef.current = bedGroup;

    // Synchronous clean base slab (hidden when a Prusa profile bed STL is active)
    const fallbackMat = new THREE.MeshStandardMaterial({
      color: 0x26282a,
      roughness: 0.65,
      metalness: 0.2,
    });
    const fallbackGeo = new THREE.BoxGeometry(bedX, 3.5, bedY);
    const fallbackMesh = new THREE.Mesh(fallbackGeo, fallbackMat);
    fallbackMesh.position.set(bedCenterX, -1.75, bedCenterY);
    fallbackMesh.receiveShadow = true;
    bedGroup.add(fallbackMesh);
    fallbackBedBaseRef.current = fallbackMesh;

    // Buildplate Surface Plane
    const bedTexture = createProceduralBedTexture(bedX, bedY, effectiveBedType);
    const planeGeo = new THREE.PlaneGeometry(bedX, bedY);
    planeGeo.rotateX(-Math.PI / 2);
    const planeMat = new THREE.MeshBasicMaterial({
      map: bedTexture,
      side: THREE.FrontSide,
    });
    const surfaceMesh = new THREE.Mesh(planeGeo, planeMat);
    surfaceMesh.position.set(bedCenterX, 0.05, bedCenterY);
    surfaceMesh.receiveShadow = true;
    bedGroup.add(surfaceMesh);
    surfacePlaneRef.current = surfaceMesh;

    // Front-Left 3D RGB Origin Axes Standing at (0, 0.06, bedY)
    const originAxes = new THREE.Group();
    originAxes.position.set(0, 0.06, bedY);

    const lineGeoRed = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(26, 0, 0),
    ]);
    originAxes.add(new THREE.Line(lineGeoRed, new THREE.LineBasicMaterial({ color: 0xef4444, linewidth: 3 })));

    const lineGeoGreen = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -26),
    ]);
    originAxes.add(new THREE.Line(lineGeoGreen, new THREE.LineBasicMaterial({ color: 0x10b981, linewidth: 3 })));

    const lineGeoBlue = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 26, 0),
    ]);
    originAxes.add(new THREE.Line(lineGeoBlue, new THREE.LineBasicMaterial({ color: 0x3b82f6, linewidth: 3 })));
    bedGroup.add(originAxes);

    // Initial Model Mesh (starts hidden with empty plate)
    const initialMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(filamentColorRef.current || '#008675'),
      roughness: 0.42,
      metalness: 0.08,
    });
    const modelMesh = new THREE.Mesh(new THREE.BufferGeometry(), initialMat);
    modelMesh.castShadow = true;
    modelMesh.receiveShadow = true;
    modelMesh.position.set(bedCenterX, 0, bedCenterY);
    modelMesh.visible = false;
    if (sceneMeshesRef.current.length) {
      for (const existing of sceneMeshesRef.current) {
        existing.visible = existing.userData.plateId === activePlateRef.current;
        scene.add(existing);
      }
      modelMeshRef.current = sceneMeshesRef.current.find((m) => m.visible) || null;
      modelMesh.geometry.dispose();
      initialMat.dispose();
    } else {
      scene.add(modelMesh);
      modelMeshRef.current = modelMesh;
    }
    (window as any).__modelLoaded = sceneMeshesRef.current.some((m) => m.visible);

    // Model-attached Paint & Text Overlay Groups
    const paintGroup = new THREE.Group();
    paintGroup.name = '__paintOverlayGroup';
    (modelMeshRef.current || modelMesh).add(paintGroup);
    paintOverlayGroupRef.current = paintGroup;

    const textGroup = new THREE.Group();
    textGroup.name = '__textOverlayGroup';
    (modelMeshRef.current || modelMesh).add(textGroup);
    textOverlayGroupRef.current = textGroup;

    // Scene-attached Brim Ears, Cut Plane, and Measure Overlays
    const brimGroup = new THREE.Group();
    brimGroup.name = '__brimEarsGroup';
    scene.add(brimGroup);
    brimEarsGroupRef.current = brimGroup;

    const cutPlaneGeo = new THREE.PlaneGeometry(Math.max(bedX, 200) * 0.8, Math.max(bedY, 200) * 0.8);
    cutPlaneGeo.rotateX(-Math.PI / 2);
    const cutPlaneMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const cutPlaneMesh = new THREE.Mesh(cutPlaneGeo, cutPlaneMat);
    cutPlaneMesh.position.set(bedCenterX, 10, bedCenterY);
    cutPlaneMesh.visible = false;
    cutPlaneMesh.renderOrder = 10;
    scene.add(cutPlaneMesh);
    cutPlaneMeshRef.current = cutPlaneMesh;

    const measureGroup = new THREE.Group();
    measureGroup.name = '__measureOverlayGroup';
    const measureHoverGroup = new THREE.Group();
    const measureSelectionGroup = new THREE.Group();
    measureGroup.add(measureHoverGroup);
    measureGroup.add(measureSelectionGroup);
    scene.add(measureGroup);
    measureOverlayGroupRef.current = measureGroup;
    measureHoverGroupRef.current = measureHoverGroup;
    measureSelectionGroupRef.current = measureSelectionGroup;

    // Resize Observer
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        const h = entry.contentRect.height;
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
          needsRenderRef.current = true;
          updatePlateAnchors();
        }
      }
    });
    ro.observe(container);

    // Initial 2D screen anchor update
    updatePlateAnchors();

    // On-Demand Animation Loop (0 renders at idle, smooth 60+ FPS when moving)
    let animId: number;
    (window as any).__renderCount = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      // Hidden workspaces must not consume a dirty frame or update controls at zero size.
      if (!isActiveRef.current || !container.clientWidth || !container.clientHeight) return;
      const dampingActive = orbit.update();
      if (dampingActive || needsRenderRef.current) {
        renderer.render(scene, camera);
        needsRenderRef.current = false;
        (window as any).__renderCount = ((window as any).__renderCount || 0) + 1;
      }
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      if (pendingTransformRaf !== null) cancelAnimationFrame(pendingTransformRaf);
      if (cancelInteractionRef.current === cancelInteraction) cancelInteractionRef.current = () => {};
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      tControls.dispose();
      orbit.dispose();
      renderer.dispose();
      if (prusaBedMeshRef.current && bedGroup) {
        bedGroup.remove(prusaBedMeshRef.current);
        prusaBedMeshRef.current.geometry.dispose();
        prusaBedMeshRef.current = null;
      }
      if (selectionBracketsRef.current && scene) {
        scene.remove(selectionBracketsRef.current);
        selectionBracketsRef.current.geometry.dispose();
        selectionBracketsRef.current = null;
      }
      if (footprintMeshRef.current && scene) {
        scene.remove(footprintMeshRef.current);
        footprintMeshRef.current.geometry.dispose();
        footprintMeshRef.current = null;
      }
      if (cutPlaneMeshRef.current && scene) {
        scene.remove(cutPlaneMeshRef.current);
        cutPlaneMeshRef.current.geometry.dispose();
        (cutPlaneMeshRef.current.material as THREE.Material).dispose();
        cutPlaneMeshRef.current = null;
      }
      disposeGroupChildren(paintOverlayGroupRef.current);
      disposeGroupChildren(textOverlayGroupRef.current);
      disposeGroupChildren(brimEarsGroupRef.current);
      disposeGroupChildren(measureHoverGroupRef.current);
      disposeGroupChildren(measureSelectionGroupRef.current);
      clearFaceOverlay();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [bedCenterX, bedCenterY, bedX, bedY, buildFeatureVisualGroup, clearFaceOverlay, commitTransform, createProceduralBedTexture, isSameMeasuredFeature, rebuildMeasureSelectionOverlay, updatePlateAnchors, updateSelectionBrackets]);

  // WebView can discard a hidden drawing buffer without changing its CSS dimensions.
  // Explicitly restore the visible viewport; keep the scene, camera and models alive.
  useEffect(() => {
    const container = mountRef.current;
    const renderer = rendererRef.current;
    if (!container || !renderer) return;
    const restoreViewport = () => {
      const camera = cameraRef.current;
      const width = container.clientWidth, height = container.clientHeight;
      if (!isActiveRef.current || !camera || width <= 0 || height <= 0) return;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      renderer.shadowMap.needsUpdate = true;
      needsRenderRef.current = true;
      updatePlateAnchors();
    };
    const frame = isActive ? requestAnimationFrame(restoreViewport) : null;
    renderer.domElement.addEventListener('webglcontextrestored', restoreViewport);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      renderer.domElement.removeEventListener('webglcontextrestored', restoreViewport);
    };
  }, [isActive, bedX, bedY, updatePlateAnchors]);

  // Update Three.js Scene Background when Viewport Tone changes (without recreating WebGLRenderer)
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (scene.background instanceof THREE.Color) {
      scene.background.set(viewportBgHex);
    } else {
      scene.background = new THREE.Color(viewportBgHex);
    }
    needsRenderRef.current = true;
  }, [viewportBgHex]);

  // --------------------------------------------------------------------------
  // 2. Exact-Profile Orca Bed Geometry & SmartPrint Silkscreen
  // --------------------------------------------------------------------------
  useEffect(() => {
    const group = bedGroupRef.current;
    const surface = surfacePlaneRef.current;
    const fallback = fallbackBedBaseRef.current;
    if (!group || !surface || !fallback) return;
    return loadBuildPlatePresentation({
      group, surface, fallback, width: bedX, depth: bedY,
      printerBrand, printerName, plateType: effectiveBedType,
      onChange: () => {
        needsRenderRef.current = true;
        if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
      },
    });
  }, [printerBrand, printerName, bedX, bedY, effectiveBedType]);

  // --------------------------------------------------------------------------
  // 3. Model Loading & Geometry Synchronization
  // --------------------------------------------------------------------------
  const buildStatsFromGeometry = useCallback((geometry: THREE.BufferGeometry): ModelParsedStats | null => {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox) return null;
    const size = new THREE.Vector3();
    geometry.boundingBox.getSize(size);
    const index = geometry.index;
    const numTriangles = index ? index.count / 3 : geometry.attributes.position.count / 3;
    const meshVol = computeGeometryVolumeCm3(geometry);
    const fallbackBoxVol = Math.round(((size.x * size.y * size.z) / 1000) * 100) / 100;
    return {
      width: Math.round(size.x * 10) / 10,
      depth: Math.round(size.z * 10) / 10,
      height: Math.round(size.y * 10) / 10,
      triangles: Math.round(numTriangles),
      volumeCm3: meshVol > 0 ? meshVol : fallbackBoxVol,
    };
  }, []);

  const selectMesh = useCallback((mesh: THREE.Mesh | null) => {
    clearAllOverlays();
    clearFaceOverlay();
    transformControlsRef.current?.detach();
    modelMeshRef.current = mesh;
    (window as any).__modelMesh = mesh;
    if (mesh) {
      const saved = mesh.userData.modelTransform as ModelTransform | undefined;
      const next = saved || {
        position: { x: mesh.position.x - bedCenterX, y: mesh.position.z - bedCenterY, z: 0 },
        rotation: { x: THREE.MathUtils.radToDeg(mesh.rotation.x), y: THREE.MathUtils.radToDeg(mesh.rotation.y), z: THREE.MathUtils.radToDeg(mesh.rotation.z) },
        scale: readPrinterScale(mesh),
      };
      transformRef.current = next;
      onTransformChangeRef.current?.(next);
      onModelParsedRef.current?.(buildStatsFromGeometry(mesh.geometry));
      if (paintOverlayGroupRef.current) mesh.add(paintOverlayGroupRef.current);
      if (textOverlayGroupRef.current) mesh.add(textOverlayGroupRef.current);
      if (['move', 'rotate', 'scale'].includes(activeToolRef.current)) transformControlsRef.current?.attach(mesh);
      setGeneratedModelName(mesh.name);
    } else {
      onModelParsedRef.current?.(null);
      setGeneratedModelName(null);
    }
    setUndoStack([]);
    setRedoStack([]);
    setModelGeometryVersion((v) => v + 1);
    updateSelectionBrackets(mesh);
    notifyScene(false);
  }, [bedCenterX, bedCenterY, buildStatsFromGeometry, clearAllOverlays, clearFaceOverlay, notifyScene, updateSelectionBrackets]);
  selectMeshRef.current = selectMesh;

  const addSceneMesh = useCallback((geometry: THREE.BufferGeometry, name: string, placement?: THREE.Matrix4, autoDrop = true) => {
    if (!sceneRef.current) throw new Error('The 3D scene is still starting.');
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
      color: filamentColorRef.current, roughness: 0.65, metalness: 0,
    }));
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.userData.plateId = activePlateRef.current;
    mesh.userData.printable = true;
    if (placement) mesh.applyMatrix4(placement);
    else mesh.position.set(bedCenterX, 0, bedCenterY);
    if (autoDrop) groundMesh(mesh);
    else {
      // Preserve floating part offsets inside imported OBJ/3MF assemblies.
      mesh.updateMatrixWorld(true);
      const minHeight = new THREE.Box3().setFromObject(mesh, true).min.y;
      mesh.userData.modelTransform = {
        position: { x: mesh.position.x - bedCenterX, y: mesh.position.z - bedCenterY, z: minHeight },
        rotation: { x: 0, y: 0, z: 0 }, scale: { x: 100, y: 100, z: 100 },
      };
    }
    sceneRef.current.add(mesh);
    sceneMeshesRef.current.push(mesh);
    return mesh;
  }, [bedCenterX, bedCenterY]);

  const arrangePlate = useCallback(() => {
    if (interactionLockedRef.current) return false;
    if (isPlateLockedRef.current) { setLoadErrorToast('Unlock this plate before arranging models.'); return false; }
    const meshes = sceneMeshesRef.current.filter((mesh) => mesh.userData.plateId === activePlateRef.current);
    try {
      arrangeMeshesOnBed(meshes, bedX, bedY, arrangeSpacing);
    } catch (error) {
      setLoadErrorToast(error instanceof Error ? error.message : 'Unable to arrange objects.');
      return false;
    }
    if (modelMeshRef.current?.visible) selectMesh(modelMeshRef.current);
    notifyScene();
    return true;
  }, [bedX, bedY, arrangeSpacing, selectMesh, notifyScene]);

  const importFiles = useCallback(async (files: File[]) => {
    if (interactionLockedRef.current) throw new Error('Wait for slicing to finish before importing models.');
    if (isPlateLockedRef.current) throw new Error('Unlock this plate before importing models.');
    const targetPlate = activePlateRef.current;
    setLoadErrorToast(null);
    setIsLoadingModel(true);
    try {
      let last: THREE.Mesh | null = null;
      for (const file of files) {
        const extension = file.name.split('.').pop()?.toLowerCase();
        const buffer = await file.arrayBuffer();
        if (interactionLockedRef.current) throw new Error('Model import paused because slicing is in progress.');
        if (targetPlate !== activePlateRef.current || isPlateLockedRef.current) {
          throw new Error('The active plate changed during import. Select the original unlocked plate and retry.');
        }
        const geometries: THREE.BufferGeometry[] = [];
        if (extension === 'stl') geometries.push(new STLLoader().parse(buffer));
        else if (extension === 'obj' || extension === '3mf') {
          const loaded = extension === 'obj'
            ? new OBJLoader().parse(new TextDecoder().decode(buffer))
            : new ThreeMFLoader().parse(buffer);
          loaded.updateMatrixWorld(true);
          loaded.traverse((child) => {
            if (child instanceof THREE.Mesh) geometries.push(child.geometry.clone().applyMatrix4(child.matrixWorld));
          });
        } else throw new Error(`Unsupported model type: ${file.name}`);
        if (!geometries.length) throw new Error(`No mesh geometry found in ${file.name}`);
        for (const geometry of geometries) {
          const position = geometry.getAttribute('position');
          if (!position || position.count < 3 || position.array.some((value) => !Number.isFinite(value))) {
            geometries.forEach((part) => part.dispose());
            throw new Error(`Invalid mesh geometry in ${file.name}`);
          }
        }
        // Keep relative placement between volumes from the same OBJ/3MF file.
        const box = new THREE.Box3();
        for (const geometry of geometries) { geometry.rotateX(-Math.PI / 2); geometry.computeBoundingBox(); box.union(geometry.boundingBox!); }
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        let placeX = bedCenterX, placeZ = bedCenterY;
        const existing = sceneMeshesRef.current.filter((m) => m.userData.plateId === activePlateRef.current);
        if (existing.length) {
          const occupied = new THREE.Box3();
          for (const mesh of existing) occupied.union(new THREE.Box3().setFromObject(mesh, true));
          placeX = occupied.max.x + arrangeSpacing + size.x / 2;
          placeZ = occupied.min.z + size.z / 2;
          if (placeX + size.x / 2 > bedX - 5) {
            placeX = 5 + size.x / 2;
            placeZ = occupied.max.z + arrangeSpacing + size.z / 2;
          }
        }
        const placement = new THREE.Matrix4().makeTranslation(placeX, 0, placeZ);
        for (let i = 0; i < geometries.length; i++) {
          const geometry = geometries[i];
          geometry.translate(-center.x, -box.min.y, -center.z);
          geometry.computeVertexNormals();
          geometry.computeBoundingBox();
          last = addSceneMesh(geometry, geometries.length > 1 ? `${file.name} (${i + 1})` : file.name, placement, extension === 'stl');
        }
      }
      if (last) {
        selectMesh(last);
        (window as any).__modelLoaded = true;
        notifyScene();
      }
    } catch (error: any) {
      setLoadErrorToast(error?.message || 'Unable to import model');
      throw error;
    } finally {
      setIsLoadingModel(false);
      if (!interactionLockedRef.current) notifyScene();
      needsRenderRef.current = true;
      if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
    }
  }, [addSceneMesh, arrangeSpacing, bedCenterX, bedCenterY, bedX, selectMesh, notifyScene]);
  importFilesRef.current = importFiles;

  const applyPendingFinding = useCallback(() => {
    const location = pendingFindingRef.current;
    if (!location || location.plateId !== activePlateRef.current) return false;
    pendingFindingRef.current = null;
    const mesh = sceneMeshesRef.current.find(item => item.userData.plateId === location.plateId && item.uuid === location.objectId);
    if (mesh) selectMesh(mesh);
    const bounds = location.bounds;
    if (bounds && Object.values(bounds).every(Number.isFinite)) {
      const box = new THREE.Box3(new THREE.Vector3(bounds.min_x, bounds.min_z, bedY - bounds.max_y),
        new THREE.Vector3(bounds.max_x, bounds.max_z, bedY - bounds.min_y));
      const previous = findingHighlightRef.current;
      if (previous) { previous.removeFromParent(); previous.geometry.dispose(); (previous.material as THREE.Material).dispose(); }
      const highlight = new THREE.Box3Helper(box, 0xf59e0b);
      sceneRef.current?.add(highlight); findingHighlightRef.current = highlight;
      const center = box.getCenter(new THREE.Vector3());
      const span = Math.max(...box.getSize(new THREE.Vector3()).toArray(), 12);
      const camera = cameraRef.current, orbit = orbitControlsRef.current;
      if (camera && orbit) {
        const direction = camera.position.clone().sub(orbit.target).normalize();
        if (direction.lengthSq() < .1) direction.set(1, 1, 1).normalize();
        orbit.target.copy(center); camera.position.copy(center).addScaledVector(direction, span * 2.2);
        camera.lookAt(center); orbit.update();
      }
    }
    (window as any).__findingFocus = location;
    needsRenderRef.current = true;
    return true;
  }, [bedY, selectMesh]);

  useImperativeHandle(forwardedRef, () => ({
    setInteractionLocked,
    importFiles,
    exportPlates: (scope) => {
      const candidates = scope === 'all' ? plates : plates.filter((p) => p.id === activePlateRef.current);
      return candidates.flatMap((plate) => {
        const meshes = sceneMeshesRef.current.filter((m) => m.userData.plateId === plate.id && m.userData.printable !== false);
        if (!meshes.length) return [];
        const issues = getBuildVolumeIssues(meshes, bedDimensionsRef.current);
        if (issues.length) throw new Error(`${plate.name}: ${issues[0].name} — ${issues[0].reason}`);
        return [{ id: plate.id, name: plate.name, settings: getPlateSliceSettings(plate), object_manifest: createObjectManifest(meshes),
          file: new File([exportMeshesAsStl(meshes, bedY)], `plate_${plate.id}_${Date.now()}.stl`, { type: 'model/stl' }) }];
      });
    },
    selectObject: (id) => { if (!interactionLockedRef.current) selectMesh(sceneMeshesRef.current.find((m) => m.uuid === id) || null); },
    locateFinding: (location) => {
      if (interactionLockedRef.current || location.plateId == null || !platesRef.current.some(plate => plate.id === location.plateId)) return;
      pendingFindingRef.current = location;
      if (location.plateId !== activePlateRef.current) setActivePlateId(location.plateId);
      else applyPendingFinding();
    },
    setObjectPrintable: (id, printable) => {
      if (interactionLockedRef.current) return;
      const mesh = sceneMeshesRef.current.find((m) => m.uuid === id);
      if (platesRef.current.find((plate) => plate.id === mesh?.userData.plateId)?.locked) return;
      if (mesh) { mesh.userData.printable = printable; notifyScene(); }
    },
    deleteSelected: () => deleteSelectedRef.current(),
    moveSelectedToPlate: (plateId) => moveSelectedToPlateRef.current(plateId),
  }), [importFiles, plates, bedY, selectMesh, notifyScene, setInteractionLocked, applyPendingFinding]);

  // Compatibility for standalone canvas callers; workspace uses the batch import handle.
  useEffect(() => {
    if (file) importFilesRef.current([file]).catch(() => {});
    else if (activeModelName) {
      let cancelled = false;
      fetch(`/api/files/stl/${encodeURIComponent(activeModelName)}`)
        .then(async (res) => { if (!res.ok) throw new Error(`Model not found: ${activeModelName}`); return res.arrayBuffer(); })
        .then((buffer) => { if (!cancelled) return importFilesRef.current([new File([buffer], activeModelName)]); })
        .catch((error) => { if (!cancelled) setLoadErrorToast(error.message); });
      return () => { cancelled = true; };
    }
  }, [file, activeModelName]);

  useEffect(() => {
    setShowPlateSettings(false);
    setPlateSettingsDraft(null);
    setIsEditingPlateName(false);
    setContextMenu(null);
    for (const mesh of sceneMeshesRef.current) mesh.visible = mesh.userData.plateId === activePlateId;
    if (!applyPendingFinding()) selectMeshRef.current(sceneMeshesRef.current.find((m) => m.visible) || null);
    (window as any).__modelLoaded = sceneMeshesRef.current.some((m) => m.visible);
    notifyScene(false);
  }, [activePlateId, notifyScene, applyPendingFinding]);

  useEffect(() => {
    plateTabListRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activePlateId, plates.length]);


  // --------------------------------------------------------------------------
  // 4. Transform & Material Synchronization
  // --------------------------------------------------------------------------
  useEffect(() => {
    const mesh = modelMeshRef.current;
    if (!mesh || !mesh.visible) return;

    applyTransformToMesh(mesh, transform);
    if (rendererRef.current) {
      rendererRef.current.shadowMap.needsUpdate = true;
    }
    needsRenderRef.current = true;
    (window as any).__modelTransform = transform;
    // Pointer/gizmo handlers may have already changed the mesh before this prop update.
    // notifyScene compares the last published transform so those edits still invalidate G-code.
    notifyScene(false);

    if (activeToolRef.current === 'measure' && (measureSel1Ref.current || measureSel2Ref.current)) {
      const nextS1 = measureSel1Ref.current
        ? reprojectWorldFeature(measureSel1Ref.current, mesh.matrixWorld)
        : null;
      const nextS2 = measureSel2Ref.current
        ? reprojectWorldFeature(measureSel2Ref.current, mesh.matrixWorld)
        : null;
      setMeasureSel1(nextS1);
      setMeasureSel2(nextS2);
      rebuildMeasureSelectionOverlay(nextS1, nextS2);
    }
  }, [
    transform,
    applyTransformToMesh,
    rebuildMeasureSelectionOverlay,
  ]);

  useEffect(() => {
    const mesh = modelMeshRef.current;
    if (!mesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (mat) {
      mat.color.set(filamentColor || '#008675');
      mat.roughness = 0.42;
      mat.metalness = 0.08;
      mat.wireframe = wireframeMode;
      mat.needsUpdate = true;
      needsRenderRef.current = true;
    }
  }, [filamentColor, wireframeMode]);

  // --------------------------------------------------------------------------
  // 5. Gizmo Mode, Cut Plane & Active Tool Handlers
  // --------------------------------------------------------------------------
  useEffect(() => {
    const tControls = transformControlsRef.current;
    const mesh = modelMeshRef.current;
    if (!tControls || !mesh) return;

    needsRenderRef.current = true;

    if (effectiveActiveTool === 'move') {
      tControls.setMode('translate');
      if (mesh.visible) tControls.attach(mesh);
    } else if (effectiveActiveTool === 'rotate') {
      tControls.setMode('rotate');
      if (mesh.visible) tControls.attach(mesh);
    } else if (effectiveActiveTool === 'scale') {
      tControls.setMode('scale');
      if (mesh.visible) tControls.attach(mesh);
    } else {
      tControls.detach();
    }

    if (effectiveActiveTool === 'measure') {
      if (mesh.visible && mesh.geometry) {
        buildPrusaMeasureCache(mesh.geometry);
      }
      if (measureSel1Ref.current || measureSel2Ref.current) {
        rebuildMeasureSelectionOverlay(measureSel1Ref.current, measureSel2Ref.current);
      }
    } else {
      disposeGroupChildren(measureHoverGroupRef.current);
      setMeasureLabelPos(null);
      setEditingLabelScale(false);
      setHoveredMeasureUid(null);
      setIsShiftPointMode(false);
      isShiftPointModeRef.current = false;
      needsRenderRef.current = true;
    }
  }, [effectiveActiveTool, rebuildMeasureSelectionOverlay]);

  const hasModel = sceneMeshesRef.current.some((mesh) => mesh.userData.plateId === activePlateId);

  // Sync 3D Cut Plane mesh when Cut Tool is active
  useEffect(() => {
    const cutMesh = cutPlaneMeshRef.current;
    if (!cutMesh) return;
    if (effectiveActiveTool === 'cut' && hasModel) {
      cutMesh.visible = true;
      cutMesh.position.set(
        bedCenterX + (transform.position.x || 0),
        Math.max(0.2, cutPlaneZ),
        bedCenterY + (transform.position.y || 0)
      );
      cutMesh.rotation.set(
        THREE.MathUtils.degToRad(cutTiltX),
        0,
        THREE.MathUtils.degToRad(cutTiltY)
      );
    } else {
      cutMesh.visible = false;
    }
    needsRenderRef.current = true;
  }, [effectiveActiveTool, hasModel, cutPlaneZ, cutTiltX, cutTiltY, bedCenterX, bedCenterY, transform.position.x, transform.position.y]);

  // --------------------------------------------------------------------------
  // 5b. Interactive "Place on Face" Overlay Patch Builder
  // --------------------------------------------------------------------------
  useEffect(() => {
    clearFaceOverlay();

    const mesh = modelMeshRef.current;
    if (
      effectiveActiveTool !== 'layOnFace' ||
      !mesh ||
      !mesh.visible ||
      !mesh.geometry?.attributes?.position ||
      mesh.geometry.attributes.position.count === 0
    ) {
      return;
    }

    const clusters = extractPlanarFaceClusters(mesh.geometry);
    const group = new THREE.Group();
    group.name = '__faceOverlayGroup';

    for (const cluster of clusters) {
      const patchGeo = new THREE.BufferGeometry();
      patchGeo.setAttribute('position', new THREE.BufferAttribute(cluster.positions, 3));
      const patchMat = new THREE.MeshBasicMaterial({
        color: 0xe2e8f0,
        opacity: 0.36,
        transparent: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        depthWrite: false,
        side: THREE.FrontSide,
      });
      const patchMesh = new THREE.Mesh(patchGeo, patchMat);
      patchMesh.renderOrder = 2;
      patchMesh.userData = {
        isFacePatch: true,
        localNormal: cluster.normal.clone().normalize(),
        area: cluster.area,
      };
      group.add(patchMesh);
    }

    mesh.add(group);
    faceOverlayGroupRef.current = group;
    setSelectableFaceCount(clusters.length);
    needsRenderRef.current = true;

    return () => {
      clearFaceOverlay();
    };
  }, [effectiveActiveTool, activeModelName, file, generatedModelName, modelGeometryVersion, clearFaceOverlay]);

  // --------------------------------------------------------------------------
  // 6. Camera Preset Views & Plate Actions
  // --------------------------------------------------------------------------
  const setCameraPreset = useCallback(
    (preset: 'iso' | 'top' | 'front' | 'right') => {
      const camera = cameraRef.current;
      const orbit = orbitControlsRef.current;
      if (!camera || !orbit) return;

      setActiveCameraView(preset);

      if (preset === 'iso') {
        camera.position.set(bedCenterX + 275, 295, bedCenterY + 275);
        camera.lookAt(bedCenterX, 0, bedCenterY);
        orbit.target.set(bedCenterX, 0, bedCenterY);
      } else if (preset === 'top') {
        camera.position.set(bedCenterX, 380, bedCenterY + 0.01);
        camera.lookAt(bedCenterX, 0, bedCenterY);
        orbit.target.set(bedCenterX, 0, bedCenterY);
      } else if (preset === 'front') {
        camera.position.set(bedCenterX, 15, bedCenterY + 340);
        camera.lookAt(bedCenterX, 10, bedCenterY);
        orbit.target.set(bedCenterX, 10, bedCenterY);
      } else if (preset === 'right') {
        camera.position.set(bedCenterX + 340, 15, bedCenterY);
        camera.lookAt(bedCenterX, 10, bedCenterY);
        orbit.target.set(bedCenterX, 10, bedCenterY);
      }
      orbit.update();
      needsRenderRef.current = true;
      updatePlateAnchors();
    },
    [bedCenterX, bedCenterY, updatePlateAnchors]
  );

  useEffect(() => {
    if (transformControlsRef.current) {
      transformControlsRef.current.enabled = !interactionLockedRef.current && !isPlateLocked;
      needsRenderRef.current = true;
    }
  }, [isPlateLocked]);

  const createPrimitive = useCallback(
    (type: PrimitiveType) => {
      if (interactionLockedRef.current || isPlateLockedRef.current) { setLoadErrorToast('Unlock this plate before adding models.'); return; }
      clearAllOverlays();
      const geo = createPrimitiveGeometry(type);
      const mesh = addSceneMesh(geo, `Primitive_${type}`);
      modelMeshRef.current = mesh;

      const name = `Primitive_${type}`;
      setGeneratedModelName(name);

      const resetT: ModelTransform = {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 100, y: 100, z: 100 },
      };
      applyTransformToMesh(mesh, resetT);
      commitTransform(resetT);
      (window as any).__modelLoaded = true;
      (window as any).__modelMesh = mesh;
      (window as any).__modelTransform = resetT;

      const stats = buildStatsFromGeometry(geo);
      if (stats && onModelParsedRef.current) {
        onModelParsedRef.current(stats);
      }
      if (stats) {
        setCutPlaneZ(Math.max(1, Math.round((stats.height / 2) * 10) / 10));
      }
      setModelGeometryVersion((v) => v + 1);
      if (rendererRef.current) {
        rendererRef.current.shadowMap.needsUpdate = true;
      }
      needsRenderRef.current = true;
      selectMesh(mesh);
      notifyScene();
      showStatusToast(`Added ${type} primitive`);
    },
    [addSceneMesh, selectMesh, notifyScene, applyTransformToMesh, buildStatsFromGeometry, clearAllOverlays, commitTransform, showStatusToast]
  );

  const deleteMeshes = useCallback((meshes: THREE.Mesh[]) => {
    if (interactionLockedRef.current) return;
    if (isPlateLockedRef.current) { setLoadErrorToast('Unlock this plate before deleting models.'); return; }
    clearAllOverlays();
    clearFaceOverlay();
    transformControlsRef.current?.detach();
    for (const mesh of meshes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      materials.forEach((material) => material.dispose());
    }
    sceneMeshesRef.current = sceneMeshesRef.current.filter((m) => !meshes.includes(m));
    selectMesh(sceneMeshesRef.current.find((m) => m.userData.plateId === activePlateRef.current) || null);
    (window as any).__modelLoaded = sceneMeshesRef.current.some((m) => m.visible);
    notifyScene();
  }, [clearAllOverlays, clearFaceOverlay, selectMesh, notifyScene]);
  const handleDeleteAllOnPlate = useCallback(() => {
    deleteMeshes(sceneMeshesRef.current.filter((m) => m.userData.plateId === activePlateRef.current));
  }, [deleteMeshes]);
  const handleDeleteSelected = useCallback(() => {
    if (modelMeshRef.current && sceneMeshesRef.current.includes(modelMeshRef.current)) deleteMeshes([modelMeshRef.current]);
  }, [deleteMeshes]);
  deleteSelectedRef.current = handleDeleteSelected;

  const handleAddPlate = useCallback(() => {
    if (interactionLockedRef.current) return;
    const nextId = nextPlateIdRef.current++;
    const newPlate = createPlateConfig(nextId, effectiveBedType);
    setPlates((prev) => [...prev, newPlate]);
    setActivePlateId(nextId);
    showStatusToast(`Added ${newPlate.name}`);
  }, [effectiveBedType, showStatusToast]);

  const handleRemovePlate = useCallback(() => {
    if (interactionLockedRef.current) return;
    if (plates.length <= 1) {
      showStatusToast('At least one plate must remain. Delete individual objects to clear it.');
      return;
    }
    if (isPlateLockedRef.current) {
      showStatusToast('Unlock this plate before removing it.');
      return;
    }
    handleDeleteAllOnPlate();
    setPlates((prev) => {
      const filtered = prev.filter((p) => p.id !== activePlateId);
      const fallback = filtered[filtered.length - 1] || filtered[0];
      if (fallback) setActivePlateId(fallback.id);
      return filtered;
    });
    showStatusToast('Removed active plate');
  }, [activePlateId, handleDeleteAllOnPlate, plates.length, showStatusToast]);

  const handleMoveSelectedToPlate = useCallback((plateId: number) => {
    if (interactionLockedRef.current) return;
    const mesh = modelMeshRef.current;
    const target = platesRef.current.find((plate) => plate.id === plateId);
    if (!mesh || !mesh.visible || !target || mesh.userData.plateId === plateId) return;
    const source = platesRef.current.find((plate) => plate.id === mesh.userData.plateId);
    if (source?.locked || target.locked) {
      showStatusToast('Unlock both plates before moving an object.');
      return;
    }
    mesh.userData.plateId = plateId;
    mesh.visible = plateId === activePlateRef.current;
    selectMesh(sceneMeshesRef.current.find((candidate) => candidate.visible) || null);
    (window as any).__modelLoaded = sceneMeshesRef.current.some((candidate) => candidate.visible);
    notifyScene();
    showStatusToast(`Moved ${mesh.name} to ${target.name}`);
  }, [notifyScene, selectMesh, showStatusToast]);
  moveSelectedToPlateRef.current = handleMoveSelectedToPlate;

  const handleTogglePlateLock = useCallback(() => {
    if (interactionLockedRef.current) return;
    setPlates((prev) =>
      prev.map((p) => (p.id === activePlateId ? { ...p, locked: !p.locked } : p))
    );
  }, [activePlateId]);

  const handleAutoOrient = useCallback(() => {
    if (interactionLockedRef.current || isPlateLockedRef.current) return;
    const mesh = modelMeshRef.current;
    if (mesh && mesh.visible && mesh.geometry?.attributes?.position?.count) {
      const clusters = extractPlanarFaceClusters(mesh.geometry);
      if (clusters.length > 0) {
        const largestNormal = clusters[0].normal.clone().normalize();
        const down = new THREE.Vector3(0, -1, 0);
        const q = new THREE.Quaternion();
        if (largestNormal.dot(down) < -0.9999) {
          q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
        } else {
          q.setFromUnitVectors(largestNormal, down);
        }
        const euler = new THREE.Euler().setFromQuaternion(q, 'XYZ');
        const round1 = (deg: number) => Math.round(deg * 10) / 10 || 0;
        commitTransform({
          position: { ...transformRef.current.position, z: 0 },
          rotation: {
            x: round1(THREE.MathUtils.radToDeg(euler.x)),
            y: round1(THREE.MathUtils.radToDeg(euler.y)),
            z: round1(THREE.MathUtils.radToDeg(euler.z)),
          },
          scale: transformRef.current.scale,
        });
        showStatusToast('Auto-oriented largest planar face to bed');
        return;
      }
    }
    commitTransform({
      position: { ...transformRef.current.position, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: transformRef.current.scale,
    });
  }, [commitTransform, showStatusToast]);

  const handleArrange = useCallback(() => {
    if (arrangePlate()) showStatusToast('Arranged objects on active plate');
  }, [arrangePlate, showStatusToast]);

  const handleCenterOnBed = useCallback(() => {
    commitTransform({
      position: { x: 0, y: 0, z: 0 },
      rotation: transformRef.current.rotation,
      scale: transformRef.current.scale,
    });
  }, [commitTransform]);

  const handleDropToBed = useCallback(() => {
    commitTransform({
      position: { ...transformRef.current.position, z: 0 },
      rotation: transformRef.current.rotation,
      scale: transformRef.current.scale,
    });
  }, [commitTransform]);

  const handleMirror = useCallback(
    (axis: 'x' | 'y' | 'z') => {
      if (interactionLockedRef.current || isPlateLockedRef.current) return;
      const mesh = modelMeshRef.current;
      if (!mesh || !mesh.visible || !mesh.geometry) return;
      const mirrored = mirrorGeometryAxis(mesh.geometry, axis);
      mesh.geometry.dispose();
      mesh.geometry = mirrored;
      applyTransformToMesh(mesh, transformRef.current);
      setModelGeometryVersion((v) => v + 1);
      if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
      needsRenderRef.current = true;
      notifyScene();
      showStatusToast(`Mirrored model along ${axis.toUpperCase()} axis`);
    },
    [applyTransformToMesh, showStatusToast]
  );

  const handleScaleToFitBed = useCallback(() => {
    if (interactionLockedRef.current || isPlateLockedRef.current) return;
    const mesh = modelMeshRef.current;
    if (!mesh || !mesh.visible || ![bedX, bedY, bedZ].every(n => Number.isFinite(n) && n > 0)) return;
    const size = getMeshDimensions(mesh);
    const maxW = bedX - Math.min(20, bedX * .1);
    const maxD = bedY - Math.min(20, bedY * .1);
    const maxH = bedZ - Math.min(10, bedZ * .1);
    const factor = Math.min(
      maxW / size.width,
      maxD / size.depth,
      maxH / size.height
    );
    if (!Number.isFinite(factor) || factor <= 0) return;
    const currentScale = readPrinterScale(mesh);
    commitTransform({
      position: { x: 0, y: 0, z: 0 },
      rotation: transformRef.current.rotation,
      scale: { x: currentScale.x * factor, y: currentScale.y * factor, z: currentScale.z * factor },
    });
    showStatusToast('Scaled to fit bed, preserving model proportions');
  }, [bedX, bedY, bedZ, commitTransform, showStatusToast]);

  const handleResetTransform = useCallback(() => {
    commitTransform({
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 100, y: 100, z: 100 },
    });
    showStatusToast('Transform reset');
  }, [commitTransform, showStatusToast]);

  const handleSplitAnalysis = useCallback((kind: 'objects' | 'parts') => {
    if (interactionLockedRef.current || isPlateLockedRef.current) return;
    const mesh = modelMeshRef.current;
    if (!mesh || !mesh.visible || !mesh.geometry) return;
    if (kind === 'parts') {
      setLoadErrorToast(UNSUPPORTED_TOOLS.splitParts);
      return;
    }
    const components = splitConnectedGeometry(mesh.geometry);
    if (components.length < 2) {
      components.forEach((geometry) => geometry.dispose());
      showStatusToast('The selected object could not be split.');
      return;
    }
    // Orca: Plater::split_object / ModelObject::split replace the source with
    // independent objects. Bake the current instance transform before auto-drop.
    mesh.updateMatrixWorld(true);
    const created = components.map((geometry, i) => addSceneMesh(geometry, `${mesh.name}_${i + 1}`, mesh.matrixWorld));
    deleteMeshes([mesh]);
    selectMesh(created[0]);
    notifyScene();
    showStatusToast(`Split into ${created.length} objects on the bed`);
  }, [addSceneMesh, deleteMeshes, selectMesh, notifyScene, showStatusToast]);

  const handlePerformCut = useCallback(() => {
    if (interactionLockedRef.current) return;
    const mesh = modelMeshRef.current;
    if (!mesh || !mesh.visible || !mesh.geometry) return;
    if (cutMode === 'Dovetail') {
      setLoadErrorToast('Dovetail cutting is not implemented in SmartPrint.');
      return;
    }
    if (!cutKeepUpper && !cutKeepLower) {
      showStatusToast('Select Keep upper and/or Keep lower');
      return;
    }

    mesh.updateMatrixWorld(true);
    const worldBox = computeMeshWorldBox(mesh);
    const worldCenter = worldBox.getCenter(new THREE.Vector3());
    const worldNormal = new THREE.Vector3(0, 1, 0)
      .applyEuler(
        new THREE.Euler(
          THREE.MathUtils.degToRad(cutTiltX),
          0,
          THREE.MathUtils.degToRad(cutTiltY)
        )
      )
      .normalize();
    const worldPoint = new THREE.Vector3(worldCenter.x, cutPlaneZ, worldCenter.z);

    const invMat = mesh.matrixWorld.clone().invert();
    const localPoint = worldPoint.clone().applyMatrix4(invMat);
    const normalMat = new THREE.Matrix3().getNormalMatrix(invMat);
    const localNormal = worldNormal.clone().applyMatrix3(normalMat).normalize();
    const localPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(localNormal, localPoint);

    const clipped = clipGeometryByPlane(mesh.geometry, localPlane, cutKeepUpper, cutKeepLower);
    if (!clipped) {
      showStatusToast('Cut plane did not intersect model');
      return;
    }

    if (cutPlaceOnBed) {
      clipped.computeBoundingBox();
      if (clipped.boundingBox) {
        clipped.translate(0, -clipped.boundingBox.min.y, 0);
      }
    }

    mesh.geometry.dispose();
    mesh.geometry = clipped;
    applyTransformToMesh(mesh, transformRef.current);
    const stats = buildStatsFromGeometry(clipped);
    if (stats && onModelParsedRef.current) {
      onModelParsedRef.current(stats);
    }
    setModelGeometryVersion((v) => v + 1);
    if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
    needsRenderRef.current = true;
    notifyScene();
    showStatusToast(`Performed ${cutMode} cut at Z=${cutPlaneZ.toFixed(1)} mm`);
  }, [applyTransformToMesh, buildStatsFromGeometry, cutKeepLower, cutKeepUpper, cutMode, cutPlaceOnBed, cutPlaneZ, cutTiltX, cutTiltY, showStatusToast]);

  const handleApplyTextShape = useCallback(() => {
    if (interactionLockedRef.current) return;
    const mesh = modelMeshRef.current;
    const textGroup = textOverlayGroupRef.current;
    if (!mesh || !mesh.visible || !textGroup) return;
    disposeGroupChildren(textGroup);

    mesh.geometry.computeBoundingBox();
    const bbox = mesh.geometry.boundingBox;
    if (!bbox) return;

    const label = textShapeText.trim() || 'SmartPrint';
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const bgColor =
        textShapeOp === 'Cut' ? '#1f2937' : textShapeOp === 'Modifier' ? '#92400e' : '#0f766e';
      ctx.fillStyle = bgColor;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
      ctx.fillStyle = '#ffffff';
      const fontFamily =
        textShapeFont === 'Mono'
          ? 'monospace'
          : textShapeFont === 'Serif'
          ? 'serif'
          : 'sans-serif';
      ctx.font = `${textShapeItalic ? 'italic ' : ''}${textShapeBold ? 'bold ' : ''}54px ${fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, canvas.width / 2, canvas.height / 2);
    }

    const tex = new THREE.CanvasTexture(canvas);
    const plaqueW = Math.max(8, Math.min(48, label.length * textShapeHeight * 0.55));
    const plaqueD = Math.max(4, textShapeHeight);
    const plaqueH = Math.max(0.4, textShapeDepth);
    const geo = new THREE.BoxGeometry(plaqueW, plaqueH, plaqueD);
    const sideMat = new THREE.MeshStandardMaterial({
      color: textShapeOp === 'Cut' ? 0x1f2937 : textShapeOp === 'Modifier' ? 0xf59e0b : 0x14b8a6,
      transparent: textShapeOp === 'Modifier',
      opacity: textShapeOp === 'Modifier' ? 0.72 : 1,
    });
    const topMat = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: textShapeOp === 'Modifier',
      opacity: textShapeOp === 'Modifier' ? 0.85 : 1,
    });
    const plaque = new THREE.Mesh(geo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
    const center = bbox.getCenter(new THREE.Vector3());
    plaque.position.set(center.x, bbox.max.y + plaqueH * 0.5, center.z);
    textGroup.add(plaque);
    needsRenderRef.current = true;
    showStatusToast(`Applied "${label}" (${textShapeOp})`);
  }, [showStatusToast, textShapeBold, textShapeDepth, textShapeFont, textShapeHeight, textShapeItalic, textShapeOp, textShapeText]);

  const handleAutoGenerateBrimEars = useCallback(() => {
    if (interactionLockedRef.current) return;
    const mesh = modelMeshRef.current;
    const brimGroup = brimEarsGroupRef.current;
    if (!mesh || !mesh.visible || !mesh.geometry || !brimGroup) return;
    disposeGroupChildren(brimGroup);

    mesh.updateMatrixWorld(true);
    const bbox = computeMeshWorldBox(mesh);
    const minY = bbox.min.y;
    const posAttr = mesh.geometry.attributes.position;
    if (!posAttr) return;

    const pts2D: Array<{ x: number; z: number }> = [];
    const seen = new Set<string>();
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
      if (v.y <= minY + 0.6) {
        const key = `${Math.round(v.x * 2)}_${Math.round(v.z * 2)}`;
        if (!seen.has(key)) {
          seen.add(key);
          pts2D.push({ x: v.x, z: v.z });
        }
      }
    }

    // Find extreme convex boundary corners (gift-wrapping / hull)
    if (pts2D.length < 3) {
      pts2D.push(
        { x: bbox.min.x, z: bbox.min.z },
        { x: bbox.max.x, z: bbox.min.z },
        { x: bbox.max.x, z: bbox.max.z },
        { x: bbox.min.x, z: bbox.max.z }
      );
    }

    const sorted = [...pts2D].sort((a, b) => (a.x === b.x ? a.z - b.z : a.x - b.x));
    const cross = (o: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }) =>
      (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
    const lower: typeof sorted = [];
    for (const p of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper: typeof sorted = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
      const p = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));

    const radius = Math.max(2, brimEarDiameter / 2);
    let placed = 0;
    for (let i = 0; i < hull.length && placed < 16; i++) {
      const prev = hull[(i - 1 + hull.length) % hull.length];
      const curr = hull[i];
      const next = hull[(i + 1) % hull.length];
      const v1 = new THREE.Vector2(prev.x - curr.x, prev.z - curr.z).normalize();
      const v2 = new THREE.Vector2(next.x - curr.x, next.z - curr.z).normalize();
      const angleDeg = THREE.MathUtils.radToDeg(Math.acos(Math.max(-1, Math.min(1, v1.dot(v2)))));
      if (angleDeg <= brimMaxCornerAngle) {
        const earGeo = new THREE.CylinderGeometry(radius, radius, 0.2, 24);
        const earMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(filamentColorRef.current || '#009688'),
          roughness: 0.5,
          transparent: true,
          opacity: 0.85,
        });
        const ear = new THREE.Mesh(earGeo, earMat);
        ear.position.set(curr.x, 0.12, curr.z);
        brimGroup.add(ear);
        placed++;
      }
    }
    needsRenderRef.current = true;
    showStatusToast(`Generated ${placed} brim ear(s)`);
  }, [brimEarDiameter, brimMaxCornerAngle, showStatusToast]);

  const handleMeasureSpan = useCallback(
    (axis: 'x' | 'y' | 'z') => {
      const mesh = modelMeshRef.current;
      if (!mesh || !mesh.visible) return;
      mesh.updateMatrixWorld(true);
      const bbox = computeMeshWorldBox(mesh);
      if (bbox.isEmpty()) return;
      const mid = bbox.getCenter(new THREE.Vector3());
      let p1: THREE.Vector3;
      let p2: THREE.Vector3;
      if (axis === 'x') {
        p1 = new THREE.Vector3(bbox.min.x, mid.y, mid.z);
        p2 = new THREE.Vector3(bbox.max.x, mid.y, mid.z);
      } else if (axis === 'y') {
        p1 = new THREE.Vector3(mid.x, mid.y, bbox.min.z);
        p2 = new THREE.Vector3(mid.x, mid.y, bbox.max.z);
      } else {
        p1 = new THREE.Vector3(mid.x, bbox.min.y, mid.z);
        p2 = new THREE.Vector3(mid.x, bbox.max.y, mid.z);
      }
      const invMat = mesh.matrixWorld.clone().invert();
      const f1: MeasuredFeature = {
        uid: `span-${axis}-min`,
        type: 'point',
        point: p1,
        label: `Point (Span ${axis.toUpperCase()} Min)`,
        localPoint: p1.clone().applyMatrix4(invMat),
      };
      const f2: MeasuredFeature = {
        uid: `span-${axis}-max`,
        type: 'point',
        point: p2,
        label: `Point (Span ${axis.toUpperCase()} Max)`,
        localPoint: p2.clone().applyMatrix4(invMat),
      };
      setEditingLabelScale(false);
      setMeasureSel1(f1);
      setMeasureSel2(f2);
      rebuildMeasureSelectionOverlay(f1, f2);
    },
    [rebuildMeasureSelectionOverlay]
  );

  // Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (interactionLockedRef.current) return;
      if (!isActiveRef.current) return;
      if (e.key === 'Shift' && activeToolRef.current === 'measure') {
        if (!isShiftPointModeRef.current) {
          isShiftPointModeRef.current = true;
          setIsShiftPointMode(true);
        }
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (mod && key === 'i') {
        e.preventDefault();
        setShowHandyMenu((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        setContextMenu(null);
        setShowHandyMenu(false);
        setShowPlateSettings(false);
        if (activeToolRef.current === 'measure') {
          if (editingLabelScaleRef.current) {
            setEditingLabelScale(false);
          } else if (measureSel2Ref.current) {
            setMeasureSel2(null);
            rebuildMeasureSelectionOverlay(measureSel1Ref.current, null);
          } else if (measureSel1Ref.current) {
            setMeasureSel1(null);
            rebuildMeasureSelectionOverlay(null, null);
          } else {
            setEffectiveActiveTool('none');
          }
          return;
        }
        setEffectiveActiveTool('none');
        return;
      }

      if (!hasModel || mod) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (activeToolRef.current === 'measure') {
          setMeasureSel1(null);
          setMeasureSel2(null);
          setEditingLabelScale(false);
          setHoveredMeasureUid(null);
          rebuildMeasureSelectionOverlay(null, null);
          return;
        }
        handleDeleteSelected();
        return;
      }

      const toggleTool = (t: string) => {
        setEffectiveActiveTool(activeToolRef.current === t ? 'none' : t);
      };

      switch (key) {
        case 'm':
          toggleTool('move');
          break;
        case 'r':
          toggleTool('rotate');
          break;
        case 's':
          toggleTool('scale');
          break;
        case 'f':
          toggleTool('layOnFace');
          break;
        case 'c':
          toggleTool('cut');
          break;
        case 'l':
          toggleTool('supportPainting');
          break;
        case 'p':
          toggleTool('seamPainting');
          break;
        case 'n':
          toggleTool('colorPainting');
          break;
        case 't':
          toggleTool('textShape');
          break;
        case 'u':
          toggleTool('measure');
          break;
        case 'b':
          toggleTool('meshBoolean');
          break;
        case 'a':
          handleArrange();
          break;
        case 'o':
          handleAutoOrient();
          break;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && isShiftPointModeRef.current) {
        isShiftPointModeRef.current = false;
        setIsShiftPointMode(false);
      }
    };

    const onWindowBlur = () => {
      if (isShiftPointModeRef.current) {
        isShiftPointModeRef.current = false;
        setIsShiftPointMode(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [handleArrange, handleAutoOrient, handleDeleteSelected, handleRedo, handleUndo, hasModel, rebuildMeasureSelectionOverlay, setEffectiveActiveTool]);

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); importFilesRef.current(Array.from(e.dataTransfer.files)).catch(() => {}); }}
      onClick={() => {
        setContextMenu(null);
        setShowHandyMenu(false);
      }}
      className="w-full h-full relative outline-none overflow-hidden select-none"
      style={{ backgroundColor: viewportBgHex }}
    >
      {/* 3D WebGL Canvas */}
      <div ref={mountRef} className="w-full h-full absolute inset-0 cursor-default" />

      {/* Model Loading Spinner */}
      {isLoadingModel && (
        <div className="absolute top-16 left-6 z-20 flex items-center gap-2 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card px-3 py-1.5 shadow-md text-xs text-fc-textPrimary font-medium">
          <div className="w-3.5 h-3.5 rounded-full border-2 border-fc-accent border-t-transparent animate-spin" />
          <span>Loading 3D Model...</span>
        </div>
      )}

      {/* Status Toast */}
      {statusToast && !loadErrorToast && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-6 z-30 bg-fc-layer1/95 text-fc-accentBright border border-fc-accent/60 rounded-fc-card shadow-lg px-3 py-1.5 text-xs font-medium flex items-center gap-2"
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span>{statusToast}</span>
        </div>
      )}

      {/* Model Load Error Toast */}
      {loadErrorToast && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-40 bg-rose-900/95 text-white border border-rose-600 rounded-fc-card shadow-xl px-4 py-2 text-xs flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0" />
          <span>{loadErrorToast}</span>
          <button
            onClick={() => setLoadErrorToast(null)}
            className="ml-2 hover:text-gray-300 cursor-pointer"
            title="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Empty Plate Overlay Card */}
      {!hasModel && !isLoadingModel && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 w-80 bg-fc-layer1/95 border border-fc-borderStrong rounded-fc-card shadow-2xl p-5 text-center space-y-3 fc-surface-highlight"
        >
          <div className="w-10 h-10 mx-auto rounded-full bg-fc-layer2 border border-fc-borderStrong flex items-center justify-center text-fc-accentBright">
            <Box className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-fc-textPrimary">No model on the plate</h3>
            <p className="text-[11px] text-fc-textSecondary">
              Import a local mesh or choose a calibration model below to get started.
            </p>
          </div>
          <button
            onClick={() => onImportFileClick && onImportFileClick()}
            className="w-full py-2 px-3 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import STL / 3MF / OBJ</span>
          </button>
          <div className="border-t border-fc-borderSubtle pt-2.5 text-left space-y-1">
            <div className="text-[10px] text-fc-textMuted uppercase font-mono px-1">
              Quick Handy Models
            </div>
            <div className="grid grid-cols-1 gap-1">
              {HANDY_MODELS.map((m) => (
                <button
                  key={m}
                  onClick={() => onSelectHandyModel && onSelectHandyModel(m)}
                  className="w-full text-left px-2.5 py-1 rounded-fc-btn bg-fc-layer2 hover:bg-fc-accent hover:text-fc-accentFg text-xs text-fc-textPrimary transition-colors cursor-pointer truncate"
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
          <div className="border-t border-fc-borderSubtle pt-2 text-left space-y-1">
            <div className="text-[10px] text-fc-textMuted uppercase font-mono px-1">
              Add Primitive
            </div>
            <div className="grid grid-cols-3 gap-1">
              {PRIMITIVE_TYPES.map((prim) => (
                <button
                  key={prim}
                  onClick={() => createPrimitive(prim)}
                  className="px-2 py-1 rounded-fc-btn bg-fc-layer2 hover:bg-fc-accent hover:text-fc-accentFg text-[11px] text-fc-textPrimary transition-colors cursor-pointer text-center"
                >
                  {prim}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          TOP FLOATING 20-ICON ORCASLICER TOOLBAR
      ========================================================================= */}
      <div
        data-tour="viewport-toolbar"
        className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center bg-fc-layer1/95 rounded-fc-card shadow-xl border border-fc-borderStrong px-1.5 py-1 space-x-0.5 max-w-[96%]"
      >
        {/* GROUP 1 (7 buttons) */}
        {/* 1. Add Model (Ctrl+I) */}
        <div className="relative">
          <button
            data-tour="viewport-add-model"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setShowHandyMenu(!showHandyMenu);
            }}
            title="Add Model (Ctrl+I)"
            className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center cursor-pointer ${
              showHandyMenu ? 'bg-fc-accentSubtle ring-1 ring-fc-accent' : 'hover:bg-fc-layer2'
            }`}
          >
            <ToolbarIcon src="/orca-icons/toolbar_open.svg" alt="Add" fallback={<Plus className="w-4 h-4" />} active={showHandyMenu} />
          </button>

          {showHandyMenu && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="absolute top-full left-0 mt-1.5 w-64 bg-fc-layer2 border border-fc-borderStrong rounded-fc-card shadow-xl py-1.5 z-40 text-xs text-fc-textPrimary"
            >
              <button
                onClick={() => {
                  if (onImportFileClick) onImportFileClick();
                  setShowHandyMenu(false);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 font-medium cursor-pointer transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Load STL / 3MF File...</span>
              </button>
              <div className="border-t border-fc-borderSubtle my-1" />
              <div className="px-3 py-1 text-[10px] text-fc-textMuted uppercase font-mono">
                QUICK HANDY MODELS
              </div>
              {HANDY_MODELS.map((m) => (
                <button
                  key={m}
                  onClick={() => {
                    if (onSelectHandyModel) onSelectHandyModel(m);
                    setShowHandyMenu(false);
                  }}
                  className="w-full text-left px-3 py-1 hover:bg-fc-accent hover:text-fc-accentFg transition-colors cursor-pointer"
                >
                  {m}
                </button>
              ))}
              <div className="border-t border-fc-borderSubtle my-1" />
              <div className="px-3 py-1 text-[10px] text-fc-textMuted uppercase font-mono">
                ADD PRIMITIVE
              </div>
              <div className="grid grid-cols-3 gap-1 px-2 pb-1">
                {PRIMITIVE_TYPES.map((prim) => (
                  <button
                    key={prim}
                    onClick={() => {
                      createPrimitive(prim);
                      setShowHandyMenu(false);
                    }}
                    className="px-2 py-1 rounded-fc-btn bg-fc-layer1 hover:bg-fc-accent hover:text-fc-accentFg text-[11px] text-center transition-colors cursor-pointer"
                  >
                    {prim}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 2. Add Plate */}
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            handleAddPlate();
          }}
          title="Add Plate"
          className="w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center hover:bg-fc-layer2 cursor-pointer"
        >
          <ToolbarIcon src="/orca-icons/toolbar_add_plate.svg" alt="Add Plate" fallback={<Grid className="w-4 h-4" />} />
        </button>

        {/* 3. Auto Orient (O) */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) handleAutoOrient();
          }}
          title="Auto Orient (O)"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            hasModel ? 'hover:bg-fc-layer2 cursor-pointer' : 'opacity-40 cursor-not-allowed'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_orient.svg" alt="Auto Orient" fallback={<RotateCw className="w-4 h-4" />} />
        </button>

        {/* 4. Arrange All Objects (A) */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) {
              handleArrange();
              setEffectiveActiveTool(effectiveActiveTool === 'arrange' ? 'none' : 'arrange');
            }
          }}
          title="Arrange All Objects (A)"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            !hasModel
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'arrange'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_arrange.svg" alt="Arrange" fallback={<Box className="w-4 h-4" />} active={effectiveActiveTool === 'arrange'} />
        </button>

        {/* 5. Split to Objects */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) handleSplitAnalysis('objects');
          }}
          title="Split to Objects"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            hasModel ? 'hover:bg-fc-layer2 cursor-pointer' : 'opacity-40 cursor-not-allowed'
          }`}
        >
          <ToolbarIcon src="/orca-icons/split_objects.svg" alt="Split to Objects" fallback={<Layers className="w-4 h-4" />} />
        </button>

        {/* 6. Split to Parts */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) handleSplitAnalysis('parts');
          }}
          title={UNSUPPORTED_TOOLS.splitParts}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            'opacity-40 cursor-not-allowed'
          }`}
        >
          <ToolbarIcon src="/orca-icons/split_parts.svg" alt="Split to Parts" fallback={<Layers className="w-4 h-4" />} />
        </button>

        {/* 7. Variable Layer Height */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'variableLayerHeight' ? 'none' : 'variableLayerHeight');
          }}
          title={UNSUPPORTED_TOOLS.variableLayerHeight}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'variableLayerHeight'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_variable_layer_height.svg" alt="Variable Layer Height" fallback={<Sliders className="w-4 h-4" />} active={effectiveActiveTool === 'variableLayerHeight'} />
        </button>

        {/* DIVIDER 1 */}
        <div className="h-5 w-[1px] bg-fc-borderStrong mx-1" />

        {/* GROUP 2 (12 buttons) */}
        {/* 8. Move Object (M) */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'move' ? 'none' : 'move');
          }}
          title="Move Object (M)"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            !hasModel
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'move'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_move.svg" alt="Move" fallback={<Move className="w-4 h-4" />} active={effectiveActiveTool === 'move'} />
        </button>

        {/* 9. Rotate Object (R) */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'rotate' ? 'none' : 'rotate');
          }}
          title="Rotate Object (R)"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            !hasModel
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'rotate'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_rotate.svg" alt="Rotate" fallback={<RotateCw className="w-4 h-4" />} active={effectiveActiveTool === 'rotate'} />
        </button>

        {/* 10. Scale Object (S) */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'scale' ? 'none' : 'scale');
          }}
          title="Scale Object (S)"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            !hasModel
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'scale'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_scale.svg" alt="Scale" fallback={<Maximize2 className="w-4 h-4" />} active={effectiveActiveTool === 'scale'} />
        </button>

        {/* 11. Lay on Face (F) */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'layOnFace' ? 'none' : 'layOnFace');
          }}
          title="Lay on Face (F)"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            !hasModel
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'layOnFace'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_flatten.svg" alt="Lay on Face" fallback={<Box className="w-4 h-4" />} active={effectiveActiveTool === 'layOnFace'} />
        </button>

        {/* 12. Cut (C) */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'cut' ? 'none' : 'cut');
          }}
          title={UNSUPPORTED_TOOLS.cut}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'cut'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_cut.svg" alt="Cut" fallback={<Scissors className="w-4 h-4" />} active={effectiveActiveTool === 'cut'} />
        </button>

        {/* 13. Support Painting (L) */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'supportPainting' ? 'none' : 'supportPainting');
          }}
          title={UNSUPPORTED_TOOLS.supportPainting}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'supportPainting'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_support.svg" alt="Support Painting" fallback={<Paintbrush className="w-4 h-4" />} active={effectiveActiveTool === 'supportPainting'} />
        </button>

        {/* 14. Seam Painting (P) */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'seamPainting' ? 'none' : 'seamPainting');
          }}
          title={UNSUPPORTED_TOOLS.seamPainting}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'seamPainting'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_seam.svg" alt="Seam Painting" fallback={<Paintbrush className="w-4 h-4" />} active={effectiveActiveTool === 'seamPainting'} />
        </button>

        {/* 15. Color Painting (N) */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'colorPainting' ? 'none' : 'colorPainting');
          }}
          title={UNSUPPORTED_TOOLS.colorPainting}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'colorPainting'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/mmu_segmentation.svg" alt="Color Painting" fallback={<Paintbrush className="w-4 h-4" />} active={effectiveActiveTool === 'colorPainting'} />
        </button>

        {/* 16. Text Shape (T) */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'textShape' ? 'none' : 'textShape');
          }}
          title={UNSUPPORTED_TOOLS.textShape}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'textShape'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_text.svg" alt="Text Shape" fallback={<Type className="w-4 h-4" />} active={effectiveActiveTool === 'textShape'} />
        </button>

        {/* 17. Measure Tool (U) */}
        <button
          disabled={!hasModel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'measure' ? 'none' : 'measure');
          }}
          title="Measure Tool (U)"
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            !hasModel
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'measure'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_measure.svg" alt="Measure" fallback={<Ruler className="w-4 h-4" />} active={effectiveActiveTool === 'measure'} />
        </button>

        {/* 18. Assembly View */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'assembly' ? 'none' : 'assembly');
          }}
          title={UNSUPPORTED_TOOLS.assembly}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'assembly'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_assemble.svg" alt="Assembly View" fallback={<Box className="w-4 h-4" />} active={effectiveActiveTool === 'assembly'} />
        </button>

        {/* 19. Brim Ears */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'brimEars' ? 'none' : 'brimEars');
          }}
          title={UNSUPPORTED_TOOLS.brimEars}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'brimEars'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_brimears.svg" alt="Brim Ears" fallback={<Box className="w-4 h-4" />} active={effectiveActiveTool === 'brimEars'} />
        </button>

        {/* DIVIDER 2 */}
        <div className="h-5 w-[1px] bg-fc-borderStrong mx-1" />

        {/* GROUP 3 (1 button + Undo/Redo) */}
        {/* 20. Mesh Boolean (B) */}
        <button
          disabled={true}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (hasModel) setEffectiveActiveTool(effectiveActiveTool === 'meshBoolean' ? 'none' : 'meshBoolean');
          }}
          title={UNSUPPORTED_TOOLS.meshBoolean}
          className={`w-7 h-7 rounded-fc-btn transition-colors flex items-center justify-center ${
            true
              ? 'opacity-40 cursor-not-allowed'
              : effectiveActiveTool === 'meshBoolean'
              ? 'bg-fc-accentSubtle ring-1 ring-fc-accent cursor-pointer'
              : 'hover:bg-fc-layer2 cursor-pointer'
          }`}
        >
          <ToolbarIcon src="/orca-icons/toolbar_meshboolean.svg" alt="Mesh Boolean" fallback={<Layers className="w-4 h-4" />} active={effectiveActiveTool === 'meshBoolean'} />
        </button>

        {/* Compact Undo / Redo */}
        <button
          disabled={undoStack.length === 0}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            handleUndo();
          }}
          title="Undo (Ctrl+Z)"
          className={`w-6 h-7 rounded-fc-btn transition-colors flex items-center justify-center text-fc-textSecondary ${
            undoStack.length > 0 ? 'hover:bg-fc-layer2 hover:text-fc-textPrimary cursor-pointer' : 'opacity-35 cursor-not-allowed'
          }`}
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          disabled={redoStack.length === 0}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            handleRedo();
          }}
          title="Redo (Ctrl+Y)"
          className={`w-6 h-7 rounded-fc-btn transition-colors flex items-center justify-center text-fc-textSecondary ${
            redoStack.length > 0 ? 'hover:bg-fc-layer2 hover:text-fc-textPrimary cursor-pointer' : 'opacity-35 cursor-not-allowed'
          }`}
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* =========================================================================
          INTERACTIVE TOOL POPOVER DIALOGS
      ========================================================================= */}
      {/* Arrange Options Popover */}
      {hasModel && effectiveActiveTool === 'arrange' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-72 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Arrange Options</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-fc-textSecondary">Objects spacing (mm)</span>
            <input
              type="number"
              step="0.5"
              value={arrangeSpacing}
              onChange={(e) => setArrangeSpacing(parseFloat(e.target.value) || 0)}
              className="w-16 bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5 text-right"
            />
          </div>
          <label className="flex items-center justify-between text-[11px] text-fc-textSecondary cursor-pointer">
            <span>Auto rotate for arrangement</span>
            <input type="checkbox" disabled title="Automatic rotation during packing is not implemented. Use Auto Orient before arranging." checked={false} onChange={(e) => setArrangeAutoRotate(e.target.checked)} className="accent-fc-accent" />
          </label>
          <label className="flex items-center justify-between text-[11px] text-fc-textSecondary cursor-pointer">
            <span>Align to Y axis</span>
            <input type="checkbox" disabled title="Y-axis packing alignment is not implemented. Arrange uses rows." checked={false} onChange={(e) => setArrangeAlignY(e.target.checked)} className="accent-fc-accent" />
          </label>
          <label className="flex items-center justify-between text-[11px] text-fc-textSecondary cursor-pointer">
            <span>Allow multiple materials</span>
            <input type="checkbox" disabled title="Per-object materials are not exported; arrangement uses a single material." checked={false} onChange={(e) => setArrangeMultiMaterial(e.target.checked)} className="accent-fc-accent" />
          </label>
          <button
            onClick={handleArrange}
            className="w-full bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
          >
            Arrange Now
          </button>
        </div>
      )}

      {/* Variable Layer Height Popover */}
      {hasModel && effectiveActiveTool === 'variableLayerHeight' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-80 text-xs text-fc-textPrimary font-sans space-y-2.5"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Variable Layer Height</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex gap-3">
            <div className="flex-1 space-y-2">
              <div>
                <div className="flex justify-between text-[10px] text-fc-textSecondary mb-0.5">
                  <span>Quality / Speed</span>
                  <span className="fc-tabular">{vlhQuality.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={vlhQuality}
                  onChange={(e) => setVlhQuality(parseFloat(e.target.value))}
                  className="w-full accent-fc-accent"
                />
                <button
                  onClick={() => {
                    const next = vlhBins.map((_, idx) => {
                      const norm = idx / Math.max(1, vlhBins.length - 1);
                      const wave = Math.abs(Math.sin(norm * Math.PI * 2.5));
                      const h = 0.08 + (1 - vlhQuality * 0.65) * 0.14 * wave;
                      return Math.round(Math.max(0.08, Math.min(0.28, h)) * 100) / 100;
                    });
                    setVlhBins(next);
                    showStatusToast('Applied adaptive layer height profile');
                  }}
                  className="w-full mt-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
                >
                  Adaptive
                </button>
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-fc-textSecondary mb-0.5">
                  <span>Smooth Radius</span>
                  <span className="fc-tabular">{vlhSmoothRadius}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={1}
                  value={vlhSmoothRadius}
                  onChange={(e) => setVlhSmoothRadius(parseInt(e.target.value, 10))}
                  className="w-full accent-fc-accent"
                />
                <div className="flex gap-1.5 mt-1">
                  <button
                    onClick={() => {
                      setVlhBins((prev) =>
                        prev.map((_, i) => {
                          const span = Math.max(1, Math.round(vlhSmoothRadius / 2));
                          let sum = 0;
                          let cnt = 0;
                          for (let j = Math.max(0, i - span); j <= Math.min(prev.length - 1, i + span); j++) {
                            sum += prev[j];
                            cnt++;
                          }
                          return Math.round((sum / cnt) * 100) / 100;
                        })
                      );
                      showStatusToast('Smoothed layer height transitions');
                    }}
                    className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
                  >
                    Smooth
                  </button>
                  <button
                    onClick={() => {
                      setVlhBins(Array(20).fill(0.2));
                      showStatusToast('Reset layer heights to 0.20 mm');
                    }}
                    className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              </div>
            </div>
            {/* Live vertical Z-height layer distribution preview bar */}
            <div className="w-12 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-btn p-1 flex flex-col-reverse justify-between gap-0.5" title="Z-Height Layer Distribution (0.08 - 0.28 mm)">
              {vlhBins.map((val, idx) => {
                const ratio = (val - 0.08) / 0.2;
                const widthPct = Math.round(35 + ratio * 65);
                const barColor = val < 0.13 ? '#22c55e' : val < 0.21 ? '#14b8a6' : '#f59e0b';
                return (
                  <div
                    key={idx}
                    style={{ width: `${widthPct}%`, backgroundColor: barColor }}
                    className="h-1.5 rounded-sm transition-all"
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Move Tool Popover */}
      {hasModel && effectiveActiveTool === 'move' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-72 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Move Object</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[10px] text-fc-textSecondary">X (mm)</label>
              <input
                type="number"
                value={transform.position.x}
                onChange={(e) => commitTransform({ ...transform, position: { ...transform.position, x: parseFloat(e.target.value) || 0 } })}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Y (mm)</label>
              <input
                type="number"
                value={transform.position.y}
                onChange={(e) => commitTransform({ ...transform, position: { ...transform.position, y: parseFloat(e.target.value) || 0 } })}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Z (mm)</label>
              <input
                type="number"
                value={transform.position.z}
                onChange={(e) => commitTransform({ ...transform, position: { ...transform.position, z: parseFloat(e.target.value) || 0 } })}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
          </div>
          <div className="flex gap-2 pt-1">
            <button onClick={handleCenterOnBed} className="flex-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer">
              Center on Bed
            </button>
            <button onClick={handleDropToBed} className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn py-1 text-xs cursor-pointer">
              Drop to Bed
            </button>
          </div>
        </div>
      )}

      {/* Rotate Tool Popover */}
      {hasModel && effectiveActiveTool === 'rotate' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-72 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Rotate Object</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[10px] text-fc-textSecondary">X (°)</label>
              <input
                type="number"
                value={transform.rotation.x}
                onChange={(e) => commitTransform({ ...transform, rotation: { ...transform.rotation, x: parseFloat(e.target.value) || 0 } })}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Y (°)</label>
              <input
                type="number"
                value={transform.rotation.y}
                onChange={(e) => commitTransform({ ...transform, rotation: { ...transform.rotation, y: parseFloat(e.target.value) || 0 } })}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Z (°)</label>
              <input
                type="number"
                value={transform.rotation.z}
                onChange={(e) => commitTransform({ ...transform, rotation: { ...transform.rotation, z: parseFloat(e.target.value) || 0 } })}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
          </div>
          <div className="flex gap-1.5 pt-1">
            <button
              onClick={() => commitTransform({ ...transform, rotation: { ...transform.rotation, z: (transform.rotation.z + 45) % 360 } })}
              className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn py-1 text-xs cursor-pointer"
            >
              +45° Z
            </button>
            <button
              onClick={() => commitTransform({ ...transform, rotation: { ...transform.rotation, z: (transform.rotation.z + 90) % 360 } })}
              className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn py-1 text-xs cursor-pointer"
            >
              +90° Z
            </button>
            <button
              onClick={() => commitTransform({ ...transform, rotation: { x: 0, y: 0, z: 0 } })}
              className="flex-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
            >
              Reset
            </button>
          </div>
        </div>
      )}

      {/* Scale Tool Popover */}
      {hasModel && effectiveActiveTool === 'scale' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-72 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Scale Object</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex items-center justify-between text-xs text-fc-textSecondary">
            <span>Uniform Scaling:</span>
            <input
              type="checkbox"
              checked={uniformScale}
              onChange={(e) => setUniformScale(e.target.checked)}
              className="accent-fc-accent cursor-pointer"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[10px] text-fc-textSecondary">X (%)</label>
              <input
                type="number"
                value={transform.scale.x}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 100;
                  commitTransform({
                    ...transform,
                    scale: uniformScale ? { x: val, y: val, z: val } : { ...transform.scale, x: val },
                  });
                }}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Y (%)</label>
              <input
                type="number"
                value={transform.scale.y}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 100;
                  commitTransform({
                    ...transform,
                    scale: uniformScale ? { x: val, y: val, z: val } : { ...transform.scale, y: val },
                  });
                }}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Z (%)</label>
              <input
                type="number"
                value={transform.scale.z}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 100;
                  commitTransform({
                    ...transform,
                    scale: uniformScale ? { x: val, y: val, z: val } : { ...transform.scale, z: val },
                  });
                }}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
          </div>
          <button
            onClick={() => commitTransform({ ...transform, scale: { x: 100, y: 100, z: 100 } })}
            className="w-full bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
          >
            Reset to 100%
          </button>
        </div>
      )}

      {/* Lay on Face Tool Popover */}
      {hasModel && effectiveActiveTool === 'layOnFace' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-80 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Lay on Face (Orient to Bed)</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-[11px] text-fc-textSecondary space-y-0.5">
            <div>Click any highlighted face directly on the 3D model to lay it flat on the bed (drag to orbit).</div>
            <div className="text-[10px] text-fc-accentBright font-medium fc-tabular">
              {selectableFaceCount} planar faces highlighted
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5 pt-1">
            {[
              { label: 'Bottom', rot: { x: 0, y: 0, z: 0 } },
              { label: 'Top', rot: { x: 180, y: 0, z: 0 } },
              { label: 'Front', rot: { x: -90, y: 0, z: 0 } },
              { label: 'Back', rot: { x: 90, y: 0, z: 0 } },
              { label: 'Left', rot: { x: 0, y: 0, z: 90 } },
              { label: 'Right', rot: { x: 0, y: 0, z: -90 } },
            ].map((f) => (
              <button
                key={f.label}
                onClick={() => {
                  commitTransform({
                    ...transform,
                    rotation: f.rot,
                    position: { ...transform.position, z: 0 },
                  });
                  setEffectiveActiveTool('none');
                }}
                className="py-1.5 bg-fc-layer2 hover:bg-fc-accent hover:text-fc-accentFg rounded-fc-btn border border-fc-borderStrong text-fc-textPrimary text-center font-medium cursor-pointer transition-colors"
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Cut Tool Popover */}
      {hasModel && effectiveActiveTool === 'cut' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-80 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Cut Tool</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div>
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-fc-textSecondary">Cut Z Height (mm)</span>
              <input
                type="number"
                step="0.5"
                value={cutPlaneZ}
                onChange={(e) => setCutPlaneZ(parseFloat(e.target.value) || 0)}
                className="w-16 bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5 text-right"
              />
            </div>
            <input
              type="range"
              min={0.5}
              max={Math.max(10, (modelStats?.height || 40) * ((transform.scale.z || 100) / 100))}
              step={0.5}
              value={cutPlaneZ}
              onChange={(e) => setCutPlaneZ(parseFloat(e.target.value))}
              className="w-full accent-fc-accent"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-fc-textSecondary">Tilt X (°)</label>
              <input
                type="number"
                min={-45}
                max={45}
                value={cutTiltX}
                onChange={(e) => setCutTiltX(parseFloat(e.target.value) || 0)}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Tilt Y (°)</label>
              <input
                type="number"
                min={-45}
                max={45}
                value={cutTiltY}
                onChange={(e) => setCutTiltY(parseFloat(e.target.value) || 0)}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
          </div>
          <div className="flex gap-1.5">
            {(['Planar', 'Dovetail'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setCutMode(m)}
                className={`flex-1 py-1 rounded-fc-btn border text-[11px] font-medium cursor-pointer ${
                  cutMode === m
                    ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="space-y-1 text-[11px] text-fc-textSecondary">
            <label className="flex items-center justify-between cursor-pointer">
              <span>Keep upper</span>
              <input type="checkbox" checked={cutKeepUpper} onChange={(e) => setCutKeepUpper(e.target.checked)} className="accent-fc-accent" />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span>Keep lower</span>
              <input type="checkbox" checked={cutKeepLower} onChange={(e) => setCutKeepLower(e.target.checked)} className="accent-fc-accent" />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span>Place cut face on bed</span>
              <input type="checkbox" checked={cutPlaceOnBed} onChange={(e) => setCutPlaceOnBed(e.target.checked)} className="accent-fc-accent" />
            </label>
          </div>
          <button
            onClick={handlePerformCut}
            className="w-full bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1.5 text-xs font-semibold cursor-pointer"
          >
            Perform Cut
          </button>
        </div>
      )}

      {/* Support Painting Popover */}
      {hasModel && effectiveActiveTool === 'supportPainting' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-80 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Support Painting</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-[10px] text-fc-textMuted">Left-click model to paint Enforcer; Shift+click for Blocker.</div>
          <div className="grid grid-cols-3 gap-1">
            {(['Enforcer', 'Blocker', 'Eraser'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setSupportPaintMode(m)}
                className={`py-1 rounded-fc-btn border text-[11px] font-medium cursor-pointer ${
                  supportPaintMode === m
                    ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-4 gap-1">
            {(['Circle', 'Sphere', 'Triangle', 'Fill'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setSupportToolType(t)}
                className={`py-1 rounded-fc-btn border text-[10px] cursor-pointer ${
                  supportToolType === t
                    ? 'bg-fc-accent text-fc-accentFg border-fc-accent'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          <div>
            <div className="flex justify-between text-[10px] text-fc-textSecondary">
              <span>Pen size</span>
              <span className="fc-tabular">{supportPenSize} mm</span>
            </div>
            <input type="range" min={1} max={20} value={supportPenSize} onChange={(e) => setSupportPenSize(parseInt(e.target.value, 10))} className="w-full accent-fc-accent" />
          </div>
          <div>
            <div className="flex justify-between text-[10px] text-fc-textSecondary">
              <span>Overhang angle (°)</span>
              <span className="fc-tabular">{supportOverhangAngle}°</span>
            </div>
            <input type="range" min={10} max={80} value={supportOverhangAngle} onChange={(e) => setSupportOverhangAngle(parseInt(e.target.value, 10))} className="w-full accent-fc-accent" />
          </div>
          <button
            onClick={() => {
              const pg = paintOverlayGroupRef.current;
              if (pg) {
                for (const c of [...pg.children]) {
                  if (c.userData?.paintCategory === 'support') {
                    pg.remove(c);
                    if (c instanceof THREE.Mesh) {
                      c.geometry?.dispose();
                      (c.material as THREE.Material)?.dispose();
                    }
                  }
                }
                needsRenderRef.current = true;
              }
            }}
            className="w-full bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
          >
            Clear Support Paint
          </button>
        </div>
      )}

      {/* Seam Painting Popover */}
      {hasModel && effectiveActiveTool === 'seamPainting' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-80 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Seam Painting</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(['Seam Enforcer', 'Seam Blocker', 'Eraser'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setSeamPaintMode(m)}
                className={`py-1 rounded-fc-btn border text-[10px] font-medium cursor-pointer ${
                  seamPaintMode === m
                    ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(['Circle', 'Sphere', 'Vertical'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setSeamToolType(t)}
                className={`py-1 rounded-fc-btn border text-[10px] cursor-pointer ${
                  seamToolType === t
                    ? 'bg-fc-accent text-fc-accentFg border-fc-accent'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          <div>
            <div className="flex justify-between text-[10px] text-fc-textSecondary">
              <span>Pen size</span>
              <span className="fc-tabular">{seamPenSize} mm</span>
            </div>
            <input type="range" min={1} max={18} value={seamPenSize} onChange={(e) => setSeamPenSize(parseInt(e.target.value, 10))} className="w-full accent-fc-accent" />
          </div>
          <button
            onClick={() => {
              const pg = paintOverlayGroupRef.current;
              if (pg) {
                for (const c of [...pg.children]) {
                  if (c.userData?.paintCategory === 'seam') {
                    pg.remove(c);
                    if (c instanceof THREE.Mesh) {
                      c.geometry?.dispose();
                      (c.material as THREE.Material)?.dispose();
                    }
                  }
                }
                needsRenderRef.current = true;
              }
            }}
            className="w-full bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
          >
            Clear Seam Paint
          </button>
        </div>
      )}

      {/* Color Painting Popover */}
      {hasModel && effectiveActiveTool === 'colorPainting' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-80 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Color Painting</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {availableColorSlots.map((slot) => (
              <button
                key={slot.id}
                onClick={() => setActivePaintColor(slot.color)}
                className={`flex items-center gap-1.5 px-2 py-1 rounded-fc-btn border text-[11px] cursor-pointer ${
                  activePaintColor === slot.color
                    ? 'border-fc-accent bg-fc-accentSubtle text-fc-textPrimary'
                    : 'border-fc-borderStrong bg-fc-layer2 text-fc-textSecondary'
                }`}
              >
                <span className="w-3 h-3 rounded-full border border-white/40" style={{ backgroundColor: slot.color }} />
                <span>{slot.name || `Slot ${slot.id}`}</span>
              </button>
            ))}
          </div>
          <div className="grid grid-cols-5 gap-1">
            {(['Circle', 'Sphere', 'Triangle', 'Height range', 'Fill'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setColorToolType(t)}
                className={`py-1 px-1 rounded-fc-btn border text-[10px] truncate cursor-pointer ${
                  colorToolType === t
                    ? 'bg-fc-accent text-fc-accentFg border-fc-accent'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
                title={t}
              >
                {t}
              </button>
            ))}
          </div>
          <div>
            <div className="flex justify-between text-[10px] text-fc-textSecondary">
              <span>Pen size</span>
              <span className="fc-tabular">{colorPenSize} mm</span>
            </div>
            <input type="range" min={1} max={20} value={colorPenSize} onChange={(e) => setColorPenSize(parseInt(e.target.value, 10))} className="w-full accent-fc-accent" />
          </div>
          <button
            onClick={() => {
              const pg = paintOverlayGroupRef.current;
              if (pg) {
                for (const c of [...pg.children]) {
                  if (c.userData?.paintCategory === 'color') {
                    pg.remove(c);
                    if (c instanceof THREE.Mesh) {
                      c.geometry?.dispose();
                      (c.material as THREE.Material)?.dispose();
                    }
                  }
                }
                needsRenderRef.current = true;
              }
            }}
            className="w-full bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
          >
            Clear Color Paint
          </button>
        </div>
      )}

      {/* Text Shape (Emboss) Popover */}
      {hasModel && effectiveActiveTool === 'textShape' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-80 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Text Shape (Emboss)</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div>
            <label className="text-[10px] text-fc-textSecondary">Text</label>
            <input
              type="text"
              value={textShapeText}
              onChange={(e) => setTextShapeText(e.target.value)}
              className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-2 py-1"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[10px] text-fc-textSecondary">Font</label>
              <select
                value={textShapeFont}
                onChange={(e) => setTextShapeFont(e.target.value)}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-1.5 py-1"
              >
                <option value="Sans">Sans</option>
                <option value="Mono">Mono</option>
                <option value="Serif">Serif</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Height (mm)</label>
              <input
                type="number"
                min={4}
                max={40}
                value={textShapeHeight}
                onChange={(e) => setTextShapeHeight(parseFloat(e.target.value) || 10)}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
            <div>
              <label className="text-[10px] text-fc-textSecondary">Depth (mm)</label>
              <input
                type="number"
                min={0.4}
                max={10}
                step={0.2}
                value={textShapeDepth}
                onChange={(e) => setTextShapeDepth(parseFloat(e.target.value) || 2)}
                className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5"
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setTextShapeBold(!textShapeBold)}
              className={`px-2.5 py-1 rounded-fc-btn border font-bold cursor-pointer ${
                textShapeBold ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright' : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
              }`}
            >
              B
            </button>
            <button
              onClick={() => setTextShapeItalic(!textShapeItalic)}
              className={`px-2.5 py-1 rounded-fc-btn border italic cursor-pointer ${
                textShapeItalic ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright' : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
              }`}
            >
              I
            </button>
            <div className="flex-1 flex gap-1">
              {(['Join', 'Cut', 'Modifier'] as const).map((op) => (
                <button
                  key={op}
                  onClick={() => setTextShapeOp(op)}
                  className={`flex-1 py-1 rounded-fc-btn border text-[10px] cursor-pointer ${
                    textShapeOp === op
                      ? 'bg-fc-accent text-fc-accentFg border-fc-accent'
                      : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                  }`}
                >
                  {op}
                </button>
              ))}
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleApplyTextShape}
              className="flex-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
            >
              Apply Text
            </button>
            <button
              onClick={() => {
                disposeGroupChildren(textOverlayGroupRef.current);
                needsRenderRef.current = true;
              }}
              className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
            >
              Remove Text
            </button>
          </div>
        </div>
      )}

      {/* PrusaSlicer 2.9+ Measure [U] Floating 3D Pill + Bottom-Left HUD */}
      {hasModel && effectiveActiveTool === 'measure' && (() => {
        const sx = (transform.scale.x || 100) / 100;
        const sy = (transform.scale.y || 100) / 100;
        const sz = (transform.scale.z || 100) / 100;
        const widthMm = modelStats ? Math.round(modelStats.width * sx * 10) / 10 : null;
        const depthMm = modelStats ? Math.round(modelStats.depth * sy * 10) / 10 : null;
        const heightMm = modelStats ? Math.round(modelStats.height * sz * 10) / 10 : null;
        const volumeCm3 =
          modelStats?.volumeCm3 != null
            ? Math.round(modelStats.volumeCm3 * sx * sy * sz * 100) / 100
            : null;
        const surfaceAreaMm2 =
          modelMeshRef.current && modelMeshRef.current.geometry
            ? computeGeometrySurfaceArea(modelMeshRef.current.geometry, sx, sy, sz)
            : null;

        const measureResult =
          measureSel1 && measureSel2 ? computePrusaMeasurement(measureSel1, measureSel2) : null;

        const applyUniformTargetScale = (currentMm: number, targetRaw: string) => {
          const targetMm = parseFloat(targetRaw);
          if (!isFinite(targetMm) || targetMm <= 0 || currentMm <= 0.0001) return;
          const ratio = targetMm / currentMm;
          const nextScale = (v: number) => Math.max(1, Math.round((v || 100) * ratio * 100) / 100);
          commitTransform({
            ...transform,
            scale: {
              x: nextScale(transform.scale.x),
              y: nextScale(transform.scale.y),
              z: nextScale(transform.scale.z),
            },
          });
          setEditingLabelScale(false);
          showStatusToast(`Scaled model by ${(ratio * 100).toFixed(1)}%`);
        };

        const restartSelection = () => {
          setMeasureSel1(null);
          setMeasureSel2(null);
          setEditingLabelScale(false);
          setHoveredMeasureUid(null);
          rebuildMeasureSelectionOverlay(null, null);
        };

        return (
          <>
            {/* Floating On-Canvas 3D Dimension Pill + Orange Edit-to-Scale Pencil */}
            {measureLabelPos && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                style={{ left: measureLabelPos.x, top: measureLabelPos.y }}
                className="absolute -translate-x-1/2 -translate-y-1/2 z-30 flex items-center gap-1 pointer-events-auto"
              >
                <div className="flex items-center gap-1.5 bg-[#1b1c1f]/95 border border-white/25 rounded-md shadow-xl px-2 py-1 text-[11px] text-white font-semibold fc-tabular backdrop-blur-sm">
                  <span>{measureLabelPos.valueMm.toFixed(3)} mm</span>
                  <button
                    type="button"
                    title="Edit dimension to scale model"
                    onClick={() => {
                      setFloatingScaleInput(measureLabelPos.valueMm.toFixed(3));
                      setEditingLabelScale((v) => !v);
                    }}
                    className="p-0.5 rounded bg-[#f59e0b] hover:bg-[#fbbf24] text-slate-950 transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                </div>

                {editingLabelScale && (
                  <div className="flex items-center gap-1 bg-[#1b1c1f]/95 border border-[#f59e0b]/70 rounded-md shadow-2xl px-2 py-1 text-[11px] text-white backdrop-blur-sm">
                    <input
                      type="number"
                      step="0.01"
                      autoFocus
                      placeholder="Enter new value (mm)"
                      value={floatingScaleInput}
                      onChange={(e) => setFloatingScaleInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          applyUniformTargetScale(measureLabelPos.valueMm, floatingScaleInput);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingLabelScale(false);
                        }
                      }}
                      className="w-24 bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded px-1.5 py-0.5 text-[11px] fc-tabular outline-none focus:border-[#f59e0b]"
                    />
                    <span className="text-[10px] text-fc-textMuted">mm</span>
                    <button
                      type="button"
                      onClick={() => applyUniformTargetScale(measureLabelPos.valueMm, floatingScaleInput)}
                      className="px-2 py-0.5 rounded bg-[#f59e0b] hover:bg-[#fbbf24] text-slate-950 font-semibold text-[10px] cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Compact Bottom-Left PrusaSlicer Measure [U] HUD */}
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute bottom-16 left-4 z-30 bg-[#1e1f22]/95 border border-fc-borderStrong rounded-fc-card shadow-2xl p-2.5 w-[340px] text-xs text-fc-textPrimary font-sans space-y-2 max-h-[calc(100vh-140px)] overflow-y-auto backdrop-blur-sm"
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-fc-borderSubtle pb-1.5">
                <div>
                  <div className="font-bold text-fc-textPrimary text-[12px] leading-tight">Measure [U]</div>
                  <div className="text-[10px] text-fc-textMuted leading-tight">Model Dimensional Inspection</div>
                </div>
                <button
                  onClick={() => setEffectiveActiveTool('none')}
                  title="Close Measure Tool"
                  className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer p-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* PrusaSlicer Hotkey Hint Table */}
              <div className="bg-fc-layer2/70 border border-fc-borderSubtle rounded px-2 py-1.5 space-y-0.5 text-[10px]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#f59e0b]">Left mouse button</span>
                  <span className="inline-flex items-center gap-1 text-fc-textSecondary">
                    <span className="w-2 h-2 rounded-[2px] bg-[#38f0f0] inline-block" />
                    <span className="w-2 h-2 rounded-[2px] bg-[#e848d8] inline-block" />
                    <span>{hoveredMeasureUid ? 'Unselect feature' : 'Select feature'}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span
                    className={`font-semibold px-1 rounded ${
                      isShiftPointMode
                        ? 'bg-[#f59e0b] text-slate-950'
                        : 'text-[#f59e0b]'
                    }`}
                  >
                    Shift
                  </span>
                  <span className={isShiftPointMode ? 'text-[#f59e0b] font-semibold' : 'text-fc-textSecondary'}>
                    Enable point selection
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#f59e0b]">Delete</span>
                  <span className="text-fc-textSecondary">Restart selection</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#f59e0b]">Esc</span>
                  <span className="text-fc-textSecondary">Clear selection / Close</span>
                </div>
              </div>

              {/* Selection 1 & Selection 2 */}
              <div className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-fc-layer2 border border-[#38f0f0]/40">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-[#38f0f0] shrink-0" />
                    <span className="font-semibold text-[#40e0d0] shrink-0">Selection 1:</span>
                    <span className="text-fc-textPrimary truncate fc-tabular">
                      {measureSel1 ? measureSel1.label : 'None'}
                    </span>
                  </div>
                  {measureSel1 && (
                    <button
                      onClick={() => {
                        setMeasureSel1(null);
                        setEditingLabelScale(false);
                        rebuildMeasureSelectionOverlay(null, measureSel2);
                      }}
                      className="text-[10px] text-fc-textMuted hover:text-fc-textPrimary shrink-0 cursor-pointer"
                    >
                      Reset 1
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-fc-layer2 border border-[#e848d8]/40">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-[#e848d8] shrink-0" />
                    <span className="font-semibold text-[#e848d8] shrink-0">Selection 2:</span>
                    <span className="text-fc-textPrimary truncate fc-tabular">
                      {measureSel2 ? measureSel2.label : 'None'}
                    </span>
                  </div>
                  {measureSel2 && (
                    <button
                      onClick={() => {
                        setMeasureSel2(null);
                        setEditingLabelScale(false);
                        rebuildMeasureSelectionOverlay(measureSel1, null);
                      }}
                      className="text-[10px] text-fc-textMuted hover:text-fc-textPrimary shrink-0 cursor-pointer"
                    >
                      Reset 2
                    </button>
                  )}
                </div>
              </div>

              {/* Compact Feature Filter & Quick 3D Span Row */}
              <div className="space-y-1">
                <div className="grid grid-cols-5 gap-1">
                  {(['auto', 'point', 'edge', 'circle', 'plane'] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => setMeasureFilter(f)}
                      className={`py-0.5 rounded-fc-btn border text-[10px] capitalize cursor-pointer ${
                        measureFilter === f
                          ? 'bg-fc-accent text-fc-accentFg border-fc-accent font-semibold'
                          : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <button
                    onClick={() => handleMeasureSpan('x')}
                    className="py-0.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-[10px] font-medium cursor-pointer"
                  >
                    Span X
                  </button>
                  <button
                    onClick={() => handleMeasureSpan('y')}
                    className="py-0.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-[10px] font-medium cursor-pointer"
                  >
                    Span Y
                  </button>
                  <button
                    onClick={() => handleMeasureSpan('z')}
                    className="py-0.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-[10px] font-medium cursor-pointer"
                  >
                    Span Z
                  </button>
                </div>
              </div>

              {/* Solo Feature Readout (Circle / Edge) */}
              {!measureResult && measureSel1?.type === 'circle' && measureSel1.radius != null && (
                <div className="p-2 rounded-fc-btn bg-fc-layer2 border border-fc-borderSubtle space-y-1 text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-fc-textSecondary">Radius:</span>
                    <span className="font-bold text-[#40e0d0] fc-tabular">{measureSel1.radius.toFixed(3)} mm</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-fc-textSecondary">Diameter:</span>
                    <span className="font-bold text-fc-textPrimary fc-tabular">{(measureSel1.diameter || measureSel1.radius * 2).toFixed(3)} mm</span>
                  </div>
                </div>
              )}

              {!measureResult && measureSel1?.type === 'edge' && measureSel1.length != null && (
                <div className="p-2 rounded-fc-btn bg-fc-layer2 border border-fc-borderSubtle flex justify-between text-[11px]">
                  <span className="text-fc-textSecondary">Length:</span>
                  <span className="font-bold text-[#40e0d0] fc-tabular">{measureSel1.length.toFixed(3)} mm</span>
                </div>
              )}

              {/* Two-Feature Measurement Readout */}
              {measureResult && (
                <div className="p-2 rounded-fc-btn bg-fc-layer2 border border-fc-borderSubtle space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="text-fc-textSecondary">Direct Distance:</span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-amber-300 fc-tabular">
                        {measureResult.directDistance.toFixed(3)} mm
                      </span>
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(measureResult.directDistance.toFixed(3)).catch(() => {});
                          showStatusToast(`Copied ${measureResult.directDistance.toFixed(3)} mm`);
                        }}
                        title="Copy distance"
                        className="p-0.5 rounded hover:bg-fc-layer3 text-fc-textMuted hover:text-fc-textPrimary cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="0.1"
                      placeholder={measureResult.directDistance.toFixed(2)}
                      value={measureScaleInput}
                      onChange={(e) => setMeasureScaleInput(e.target.value)}
                      className="flex-1 bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input fc-tabular px-1.5 py-0.5 text-[11px]"
                    />
                    <span className="text-[10px] text-fc-textMuted">mm</span>
                    <button
                      onClick={() => applyUniformTargetScale(measureResult.directDistance, measureScaleInput)}
                      className="px-2 py-0.5 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn text-[11px] font-semibold cursor-pointer"
                    >
                      Scale
                    </button>
                  </div>
                  {measureResult.perpendicularDistance !== null && (
                    <div className="flex justify-between">
                      <span className="text-fc-textSecondary">Perpendicular Dist:</span>
                      <span className="fc-tabular font-medium">
                        {measureResult.perpendicularDistance.toFixed(3)} mm
                      </span>
                    </div>
                  )}
                  {measureResult.angleDeg !== null && (
                    <div className="flex justify-between">
                      <span className="text-fc-textSecondary">Angle:</span>
                      <span className="fc-tabular font-medium">{measureResult.angleDeg.toFixed(2)}°</span>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-1 pt-0.5 text-center fc-tabular text-[10px]">
                    <div className="bg-fc-layer1 rounded px-1 py-0.5 text-rose-400">
                      ΔX {measureResult.dx.toFixed(3)}
                    </div>
                    <div className="bg-fc-layer1 rounded px-1 py-0.5 text-emerald-400">
                      ΔY {measureResult.dy.toFixed(3)}
                    </div>
                    <div className="bg-fc-layer1 rounded px-1 py-0.5 text-sky-400">
                      ΔZ {measureResult.dz.toFixed(3)}
                    </div>
                  </div>
                </div>
              )}

              {/* Compact Model BBox Summary */}
              <div className="grid grid-cols-3 gap-1.5 bg-fc-layer2 p-1.5 rounded-fc-btn border border-fc-borderSubtle text-center fc-tabular">
                <div>
                  <div className="text-[9px] text-fc-textMuted">WIDTH (X)</div>
                  <div className="font-bold text-[11px] text-fc-textPrimary">
                    {widthMm != null ? `${widthMm} mm` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] text-fc-textMuted">DEPTH (Y)</div>
                  <div className="font-bold text-[11px] text-fc-textPrimary">
                    {depthMm != null ? `${depthMm} mm` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] text-fc-textMuted">HEIGHT (Z)</div>
                  <div className="font-bold text-[11px] text-fc-textPrimary">
                    {heightMm != null ? `${heightMm} mm` : '—'}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1 text-[10px] text-fc-textSecondary text-center fc-tabular">
                <div className="bg-fc-layer2/60 rounded px-1 py-0.5">
                  <div className="text-[9px] text-fc-textMuted">Surface Area</div>
                  <div className="text-fc-textPrimary font-medium">
                    {surfaceAreaMm2 != null && surfaceAreaMm2 > 0
                      ? `${surfaceAreaMm2.toLocaleString(undefined, { maximumFractionDigits: 1 })} mm²`
                      : '—'}
                  </div>
                </div>
                <div className="bg-fc-layer2/60 rounded px-1 py-0.5">
                  <div className="text-[9px] text-fc-textMuted">Triangles</div>
                  <div className="text-fc-textPrimary font-medium">
                    {modelStats ? modelStats.triangles.toLocaleString() : '—'}
                  </div>
                </div>
                <div className="bg-fc-layer2/60 rounded px-1 py-0.5">
                  <div className="text-[9px] text-fc-textMuted">Volume</div>
                  <div className="text-fc-textPrimary font-medium">
                    {volumeCm3 != null ? `${volumeCm3} cm³` : '—'}
                  </div>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                <button
                  onClick={restartSelection}
                  className="bg-[#f59e0b] hover:bg-[#fbbf24] text-slate-950 rounded-fc-btn py-1 text-[11px] font-semibold cursor-pointer"
                >
                  Restart selection
                </button>
                <button
                  onClick={() => setEffectiveActiveTool('none')}
                  className="bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn py-1 text-[11px] font-semibold cursor-pointer"
                >
                  Close Inspector
                </button>
              </div>
            </div>
          </>
        );
      })()}

      {/* Assembly View Popover */}
      {hasModel && effectiveActiveTool === 'assembly' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-72 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Assembly View</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {(['Face-to-Face', 'Point-to-Point'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setAssemblyAlignMode(m)}
                className={`py-1 rounded-fc-btn border text-[11px] cursor-pointer ${
                  assemblyAlignMode === m
                    ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <div>
            <div className="flex justify-between text-[10px] text-fc-textSecondary">
              <span>Explode Distance (mm)</span>
              <span className="fc-tabular">{assemblyExplodeDist} mm</span>
            </div>
            <input
              type="range"
              min={0}
              max={50}
              value={assemblyExplodeDist}
              onChange={(e) => {
                const d = parseFloat(e.target.value);
                setAssemblyExplodeDist(d);
                commitTransform({ ...transform, position: { ...transform.position, z: d } });
              }}
              className="w-full accent-fc-accent"
            />
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => {
                handleCenterOnBed();
                showStatusToast(`Centered mate (${assemblyAlignMode})`);
              }}
              className="flex-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
            >
              Center Mate
            </button>
            <button
              onClick={() => {
                setAssemblyExplodeDist(0);
                handleDropToBed();
              }}
              className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
            >
              Reset Assembly
            </button>
          </div>
        </div>
      )}

      {/* Brim Ears Popover */}
      {hasModel && effectiveActiveTool === 'brimEars' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-72 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Brim Ears</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-[10px] text-fc-textMuted">Click bed perimeter to add a 0.2mm circular brim ear.</div>
          <div>
            <div className="flex justify-between text-[10px] text-fc-textSecondary">
              <span>Ear Diameter (mm)</span>
              <span className="fc-tabular">{brimEarDiameter} mm</span>
            </div>
            <input type="range" min={4} max={25} value={brimEarDiameter} onChange={(e) => setBrimEarDiameter(parseInt(e.target.value, 10))} className="w-full accent-fc-accent" />
          </div>
          <div>
            <div className="flex justify-between text-[10px] text-fc-textSecondary">
              <span>Max Corner Angle (°)</span>
              <span className="fc-tabular">{brimMaxCornerAngle}°</span>
            </div>
            <input type="range" min={60} max={160} value={brimMaxCornerAngle} onChange={(e) => setBrimMaxCornerAngle(parseInt(e.target.value, 10))} className="w-full accent-fc-accent" />
          </div>
          <div className="flex flex-col gap-1.5">
            <button
              onClick={handleAutoGenerateBrimEars}
              className="w-full bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
            >
              Auto-Generate on Corners
            </button>
            <button
              onClick={() => {
                disposeGroupChildren(brimEarsGroupRef.current);
                needsRenderRef.current = true;
                showStatusToast('Cleared all brim ears');
              }}
              className="w-full bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn py-1 text-xs cursor-pointer"
            >
              Clear All Ears
            </button>
          </div>
        </div>
      )}

      {/* Mesh Boolean Popover */}
      {hasModel && effectiveActiveTool === 'meshBoolean' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-30 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 w-72 text-xs text-fc-textPrimary font-sans space-y-2"
        >
          <div className="font-bold text-fc-accentBright flex items-center justify-between border-b border-fc-borderSubtle pb-1">
            <span>Mesh Boolean</span>
            <button onClick={() => setEffectiveActiveTool('none')} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(['Union', 'Difference', 'Intersection'] as const).map((op) => (
              <button
                key={op}
                onClick={() => setBooleanOp(op)}
                className={`py-1 rounded-fc-btn border text-[11px] font-medium cursor-pointer ${
                  booleanOp === op
                    ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright'
                    : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary'
                }`}
              >
                {op}
              </button>
            ))}
          </div>
          <label className="flex items-center justify-between text-[11px] text-fc-textSecondary cursor-pointer">
            <span>Delete input</span>
            <input type="checkbox" checked={booleanDeleteInput} onChange={(e) => setBooleanDeleteInput(e.target.checked)} className="accent-fc-accent" />
          </label>
          <button
            onClick={() => {
              const mesh = modelMeshRef.current;
              if (!mesh || !mesh.visible || !mesh.geometry) return;
              const stats = buildStatsFromGeometry(mesh.geometry);
              showStatusToast(
                `Mesh Boolean (${booleanOp}): ${stats?.triangles?.toLocaleString() || 0} tris${booleanDeleteInput ? ' [clean]' : ''}`
              );
              needsRenderRef.current = true;
            }}
            className="w-full bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs font-semibold cursor-pointer"
          >
            Execute Boolean
          </button>
        </div>
      )}

      {/* =========================================================================
          3D-ALIGNED RIGHT-EDGE PLATE ACTION BUTTONS & MULTI-PLATE SWITCHER
      ========================================================================= */}
      {plateUiPos?.buttons && plateUiPos.buttons.length >= 6 && (
        <>
          {/* Button 0: Remove Plate; the final plate always remains. */}
          <button
            disabled={plates.length <= 1 || isPlateLocked}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => handleRemovePlate()}
            title={plates.length <= 1 ? 'At least one plate must remain' : isPlateLocked ? 'Unlock plate before removing it' : 'Remove Plate'}
            style={{
              position: 'absolute',
              left: `${plateUiPos.buttons[0].x}px`,
              top: `${plateUiPos.buttons[0].y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`z-20 w-6 h-6 rounded-fc-btn flex items-center justify-center bg-fc-layer2 shadow-md border border-fc-borderStrong text-fc-textPrimary transition-colors ${
              plates.length > 1 && !isPlateLocked
                ? 'hover:border-fc-accent hover:bg-fc-layer3 hover:text-fc-danger cursor-pointer'
                : 'opacity-35 cursor-not-allowed'
            }`}
          >
            <Trash2 className="w-3 h-3" />
          </button>

          {/* Button 1: Auto-Orient plate */}
          <button
            disabled={!hasModel || isPlateLocked}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => hasModel && handleAutoOrient()}
            title="Auto-Orient selected object"
            style={{
              position: 'absolute',
              left: `${plateUiPos.buttons[1].x}px`,
              top: `${plateUiPos.buttons[1].y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`z-20 w-6 h-6 rounded-fc-btn flex items-center justify-center bg-fc-layer2 shadow-md border border-fc-borderStrong text-fc-textPrimary transition-colors ${
              hasModel && !isPlateLocked
                ? 'hover:border-fc-accent hover:bg-fc-layer3 hover:text-fc-accentBright cursor-pointer'
                : 'opacity-35 cursor-not-allowed'
            }`}
          >
            <RotateCw className="w-3 h-3" />
          </button>

          {/* Button 2: Auto-Arrange plate */}
          <button
            disabled={!hasModel || isPlateLocked}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => hasModel && handleArrange()}
            title="Auto-Arrange plate objects"
            style={{
              position: 'absolute',
              left: `${plateUiPos.buttons[2].x}px`,
              top: `${plateUiPos.buttons[2].y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`z-20 w-6 h-6 rounded-fc-btn flex items-center justify-center bg-fc-layer2 shadow-md border border-fc-borderStrong text-fc-textPrimary transition-colors ${
              hasModel && !isPlateLocked
                ? 'hover:border-fc-accent hover:bg-fc-layer3 hover:text-fc-accentBright cursor-pointer'
                : 'opacity-35 cursor-not-allowed'
            }`}
          >
            <Box className="w-3 h-3" />
          </button>

          {/* Button 3: Lock / Unlock plate */}
          <button
            onPointerDown={(e) => e.stopPropagation()}
            onClick={handleTogglePlateLock}
            title={isPlateLocked ? 'Unlock plate' : 'Lock plate'}
            style={{
              position: 'absolute',
              left: `${plateUiPos.buttons[3].x}px`,
              top: `${plateUiPos.buttons[3].y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`z-20 w-6 h-6 rounded-fc-btn flex items-center justify-center shadow-md border transition-colors ${
              isPlateLocked
                ? 'bg-fc-accentSubtle border-fc-accent text-fc-accentBright cursor-pointer'
                : 'bg-fc-layer2 border-fc-borderStrong text-fc-textPrimary hover:border-fc-accent hover:bg-fc-layer3 hover:text-fc-accentBright cursor-pointer'
            }`}
          >
            {isPlateLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          </button>

          {/* Button 4: Plate Settings (Editable Dialog) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: `${plateUiPos.buttons[4].x}px`,
              top: `${plateUiPos.buttons[4].y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className="z-20 relative"
          >
            {(() => {
              const isOverridden =
                activePlate.printSequence !== 'Default' ||
                activePlate.spiralVase !== 'Default' ||
                activePlate.firstLayerFilamentSeq !== 'Auto' ||
                activePlate.otherLayersFilamentSeq !== 'Auto' ||
                activePlate.skirtStartAngle !== 0 ||
                activePlate.bedType !== plateType;
              return (
                <button
                  onClick={() => {
                    if (!showPlateSettings) {
                      setPlateSettingsDraft({ ...activePlate });
                    }
                    setShowPlateSettings(!showPlateSettings);
                  }}
                  title="Plate Settings"
                  className="relative w-6 h-6 rounded-fc-btn flex items-center justify-center bg-fc-layer2 shadow-md border border-fc-borderStrong hover:border-fc-accent hover:bg-fc-layer3 text-fc-textPrimary hover:text-fc-accentBright transition-colors cursor-pointer"
                >
                  <Settings className="w-3 h-3" />
                  {isOverridden && (
                    <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-teal-400 ring-1 ring-fc-layer1" />
                  )}
                </button>
              );
            })()}

            {showPlateSettings && plateSettingsDraft && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute right-full top-0 mr-2 w-72 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-3 z-40 text-xs text-fc-textPrimary space-y-2 max-h-[75vh] overflow-y-auto"
              >
                <div className="font-bold text-fc-accentBright border-b border-fc-borderSubtle pb-1 flex items-center justify-between">
                  <span>{activePlate.name} Settings</span>
                  <button onClick={() => setShowPlateSettings(false)} className="text-fc-textMuted hover:text-fc-textPrimary cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div>
                  <label className="text-[10px] text-fc-textSecondary">Plate Name</label>
                  <input
                    type="text"
                    value={plateSettingsDraft.name}
                    onChange={(e) => setPlateSettingsDraft({ ...plateSettingsDraft, name: e.target.value })}
                    className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-2 py-1"
                  />
                </div>

                <div>
                  <label className="text-[10px] text-fc-textSecondary">Bed Type</label>
                  <select
                    value={plateSettingsDraft.bedType}
                    onChange={(e) => setPlateSettingsDraft({ ...plateSettingsDraft, bedType: e.target.value })}
                    className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-2 py-1"
                  >
                    {BED_TYPE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] text-fc-textSecondary">Print Sequence</label>
                  <select
                    value={plateSettingsDraft.printSequence}
                    onChange={(e) => setPlateSettingsDraft({ ...plateSettingsDraft, printSequence: e.target.value })}
                    className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-2 py-1"
                  >
                    <option value="Default">Default</option>
                    <option value="By layer">By layer</option>
                    <option value="By object">By object</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] text-fc-textSecondary">First layer filament sequence</label>
                  <select
                    disabled
                    title="Custom filament sequences are not supported by the slicing API."
                    value={plateSettingsDraft.firstLayerFilamentSeq}
                    onChange={(e) =>
                      setPlateSettingsDraft({
                        ...plateSettingsDraft,
                        firstLayerFilamentSeq: e.target.value as 'Auto' | 'Custom',
                      })
                    }
                    className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-2 py-1"
                  >
                    <option value="Auto">Auto</option>
                    <option value="Custom">Custom</option>
                  </select>
                  {plateSettingsDraft.firstLayerFilamentSeq === 'Custom' && (
                    <input
                      type="text"
                      value={plateSettingsDraft.firstLayerCustomOrder}
                      onChange={(e) =>
                        setPlateSettingsDraft({ ...plateSettingsDraft, firstLayerCustomOrder: e.target.value })
                      }
                      placeholder="1,2,3,4"
                      className="w-full mt-1 bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-2 py-0.5 fc-tabular"
                    />
                  )}
                </div>

                <div>
                  <label className="text-[10px] text-fc-textSecondary">Other layers filament sequence</label>
                  <select
                    disabled
                    title="Custom filament sequences are not supported by the slicing API."
                    value={plateSettingsDraft.otherLayersFilamentSeq}
                    onChange={(e) =>
                      setPlateSettingsDraft({
                        ...plateSettingsDraft,
                        otherLayersFilamentSeq: e.target.value as 'Auto' | 'Custom',
                      })
                    }
                    className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-2 py-1"
                  >
                    <option value="Auto">Auto</option>
                    <option value="Custom">Custom</option>
                  </select>
                  {plateSettingsDraft.otherLayersFilamentSeq === 'Custom' && (
                    <div className="grid grid-cols-2 gap-1.5 mt-1">
                      <div>
                        <label className="text-[9px] text-fc-textMuted">Start layer</label>
                        <input
                          type="number"
                          min={2}
                          value={plateSettingsDraft.otherLayersStartLayer}
                          onChange={(e) =>
                            setPlateSettingsDraft({
                              ...plateSettingsDraft,
                              otherLayersStartLayer: parseInt(e.target.value, 10) || 2,
                            })
                          }
                          className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-1.5 py-0.5 fc-tabular"
                        />
                      </div>
                      <div>
                        <label className="text-[9px] text-fc-textMuted">End layer</label>
                        <input
                          type="number"
                          min={2}
                          value={plateSettingsDraft.otherLayersEndLayer}
                          onChange={(e) =>
                            setPlateSettingsDraft({
                              ...plateSettingsDraft,
                              otherLayersEndLayer: parseInt(e.target.value, 10) || 999,
                            })
                          }
                          className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-1.5 py-0.5 fc-tabular"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-fc-textSecondary">Spiral vase</label>
                    <select
                      value={plateSettingsDraft.spiralVase}
                      onChange={(e) =>
                        setPlateSettingsDraft({
                          ...plateSettingsDraft,
                          spiralVase: e.target.value as 'Default' | 'Enable' | 'Disable',
                        })
                      }
                      className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-1.5 py-1"
                    >
                      <option value="Default">Default</option>
                      <option value="Enable">Enable</option>
                      <option value="Disable">Disable</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-fc-textSecondary">Skirt start angle (°)</label>
                    <input
                      type="number"
                      disabled
                      title="Skirt start angle is not supported by the slicing API."
                      min={0}
                      max={360}
                      value={plateSettingsDraft.skirtStartAngle}
                      onChange={(e) =>
                        setPlateSettingsDraft({
                          ...plateSettingsDraft,
                          skirtStartAngle: parseFloat(e.target.value) || 0,
                        })
                      }
                      className="w-full bg-fc-input border border-fc-borderStrong text-fc-textPrimary rounded-fc-input px-1.5 py-1 fc-tabular"
                    />
                  </div>
                </div>

                <div className="text-[10px] text-fc-textMuted fc-tabular">
                  Build Volume: {bedX} × {bedY} × {bedZ} mm
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    onClick={() => {
                      const resetCfg: PlateConfig = {
                        ...createPlateConfig(plateSettingsDraft.id, plateType || 'Smooth High Temp Plate'),
                        name: plateSettingsDraft.name,
                        locked: plateSettingsDraft.locked,
                      };
                      setPlateSettingsDraft(resetCfg);
                      showStatusToast('Reset draft settings. Apply to save.');
                    }}
                    className="flex-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn py-1 text-xs cursor-pointer"
                  >
                    Reset
                  </button>
                  <button
                    disabled={isPlateLocked}
                    onClick={() => {
                      setPlates((prev) => updatePlateSettings(prev, plateSettingsDraft));
                      setShowPlateSettings(false);
                      showStatusToast(`Updated ${plateSettingsDraft.name} settings`);
                    }}
                    className="flex-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn py-1 text-xs cursor-pointer font-semibold"
                  >
                    Apply
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Button 5: Import model to plate */}
          <button
            disabled={isPlateLocked}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onImportFileClick}
            title="Import model to plate"
            style={{
              position: 'absolute',
              left: `${plateUiPos.buttons[5].x}px`,
              top: `${plateUiPos.buttons[5].y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className="z-20 w-6 h-6 rounded-fc-btn flex items-center justify-center bg-fc-layer2 shadow-md border border-fc-borderStrong hover:border-fc-accent hover:bg-fc-layer3 text-fc-textPrimary hover:text-fc-accentBright transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <Upload className="w-3 h-3" />
          </button>
        </>
      )}

      {/* 2. Interactive Multi-Plate Switcher Badges & Editable Plate Name */}
      {plateUiPos?.badge && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: '50%',
            top: `${plateUiPos.badge.y}px`,
            transform: 'translate(-50%, -50%)',
            maxWidth: 'calc(100% - 32px)',
          }}
          className="z-20 flex items-center gap-1 min-w-0 select-none transition-all duration-75"
        >
          <div ref={plateTabListRef} role="group" aria-label="Build plates" className="flex items-center gap-1 min-w-0 overflow-x-auto py-1">
          {plates.map((p) => {
            const isActive = p.id === activePlateId;
            return (
              <button
                key={p.id}
                onClick={() => {
                  setActivePlateId(p.id);
                  setIsEditingPlateName(false);
                }}
                title={p.name}
                aria-label={`Select ${p.name}`}
                aria-pressed={isActive}
                className={`w-7 h-7 shrink-0 rounded-fc-btn font-black flex items-center justify-center text-xs shadow-md fc-tabular cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-fc-accent text-fc-accentFg'
                    : 'bg-fc-layer2 text-fc-textSecondary border border-fc-borderStrong hover:text-fc-textPrimary'
                }`}
              >
                {String(p.id).padStart(2, '0')}
              </button>
            );
          })}
          </div>
          <div className="flex shrink-0 items-center gap-1 bg-fc-layer1/90 border border-fc-borderStrong rounded-fc-btn px-2 py-1 text-[11px] text-fc-textPrimary shadow-md">
            {isEditingPlateName ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = plateNameDraft.trim();
                  if (trimmed) {
                    setPlates((prev) =>
                      prev.map((pl) => (pl.id === activePlateId ? { ...pl, name: trimmed } : pl))
                    );
                  }
                  setIsEditingPlateName(false);
                }}
                className="flex items-center gap-1"
              >
                <input
                  autoFocus
                  type="text"
                  value={plateNameDraft}
                  onChange={(e) => setPlateNameDraft(e.target.value)}
                  onBlur={() => {
                    const trimmed = plateNameDraft.trim();
                    if (trimmed) {
                      setPlates((prev) =>
                        prev.map((pl) => (pl.id === activePlateId ? { ...pl, name: trimmed } : pl))
                      );
                    }
                    setIsEditingPlateName(false);
                  }}
                  className="w-24 bg-fc-input border border-fc-accent rounded px-1 py-0 text-[11px] text-fc-textPrimary outline-none"
                />
                <button type="submit" className="text-fc-accentBright cursor-pointer">
                  <Check className="w-3 h-3" />
                </button>
              </form>
            ) : (
              <>
                <span className="max-w-[96px] truncate font-medium">{activePlate?.name || 'Plate 1'}</span>
                <button
                  onClick={() => {
                    setPlateNameDraft(activePlate?.name || 'Plate 1');
                    setIsEditingPlateName(true);
                  }}
                  title="Edit plate name"
                  className="w-4 h-4 flex items-center justify-center opacity-75 hover:opacity-100 cursor-pointer"
                >
                  <img
                    src="/orca-icons/plate_name_edit.svg"
                    alt="Edit name"
                    className="w-3.5 h-3.5 object-contain"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* =========================================================================
          RIGHT-CLICK CONTEXT MENU (Model & Plate Actions)
      ========================================================================= */}
      {contextMenu && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="absolute z-50 w-52 bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl py-1.5 text-xs text-fc-textPrimary"
        >
          {contextMenu.target === 'model' ? (
            <fieldset disabled={isPlateLocked} className="contents">
              <button
                onClick={() => {
                  handleCenterOnBed();
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Center on Bed
              </button>
              <button
                onClick={() => {
                  handleAutoOrient();
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Auto-Orient (O)
              </button>
              <button
                onClick={() => {
                  setEffectiveActiveTool('layOnFace');
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Lay on Face (F)
              </button>
              <div className="border-t border-fc-borderSubtle my-1" />
              <div className="px-3 py-1 flex items-center justify-between gap-1">
                <span className="text-[11px] text-fc-textSecondary">Mirror:</span>
                <div className="flex gap-1">
                  {(['x', 'y', 'z'] as const).map((ax) => (
                    <button
                      key={ax}
                      onClick={() => {
                        handleMirror(ax);
                        setContextMenu(null);
                      }}
                      className="px-2 py-0.5 rounded bg-fc-layer2 hover:bg-fc-accent hover:text-fc-accentFg text-[10px] font-bold uppercase cursor-pointer"
                    >
                      {ax}
                    </button>
                  ))}
                </div>
              </div>
              <button
                onClick={() => {
                  handleScaleToFitBed();
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Scale to Fit Bed
              </button>
              <button
                onClick={() => {
                  handleResetTransform();
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Reset Transform
              </button>
              <div className="border-t border-fc-borderSubtle my-1" />
              <button
                onClick={() => {
                  handleDeleteSelected();
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 text-rose-400 hover:bg-rose-600 hover:text-white cursor-pointer"
              >
                Delete Object (Del)
              </button>
            </fieldset>
          ) : (
            <>
              <button
                disabled={isPlateLocked}
                onClick={() => {
                  if (onImportFileClick) onImportFileClick();
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Add Model...
              </button>
              <div className="px-3 py-1 text-[10px] text-fc-textMuted uppercase font-mono">Add Primitive</div>
              <div className="grid grid-cols-3 gap-1 px-2 pb-1">
                {PRIMITIVE_TYPES.map((prim) => (
                  <button
                    key={prim}
                    disabled={isPlateLocked}
                    onClick={() => {
                      createPrimitive(prim);
                      setContextMenu(null);
                    }}
                    className="px-1.5 py-0.5 rounded bg-fc-layer2 hover:bg-fc-accent hover:text-fc-accentFg text-[10px] text-center cursor-pointer"
                  >
                    {prim}
                  </button>
                ))}
              </div>
              <div className="border-t border-fc-borderSubtle my-1" />
              <button
                onClick={() => {
                  handleAddPlate();
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Add Plate
              </button>
              <button
                disabled={!hasModel || isPlateLocked}
                onClick={() => {
                  if (hasModel) handleArrange();
                  setContextMenu(null);
                }}
                className={`w-full text-left px-3 py-1.5 ${
                  hasModel && !isPlateLocked ? 'hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer' : 'opacity-40 cursor-not-allowed'
                }`}
              >
                Arrange All (A)
              </button>
              <button
                disabled={!hasModel}
                onClick={() => {
                  if (hasModel) handleAutoOrient();
                  setContextMenu(null);
                }}
                className={`w-full text-left px-3 py-1.5 ${
                  hasModel ? 'hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer' : 'opacity-40 cursor-not-allowed'
                }`}
              >
                Auto-Orient All (O)
              </button>
              <button
                onClick={() => {
                  setPlateSettingsDraft({ ...activePlate });
                  setShowPlateSettings(true);
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Plate Settings...
              </button>
              <button
                onClick={() => {
                  setCameraPreset('iso');
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg cursor-pointer"
              >
                Reset Camera View
              </button>
            </>
          )}
        </div>
      )}

      {/* =========================================================================
          BOTTOM-LEFT ISOMETRIC 3D VIEW CUBE & RGB AXES
      ========================================================================= */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute bottom-3 left-3 z-20 flex flex-col items-start select-none"
      >
        <div className="relative w-24 h-24 flex items-center justify-center" title="Isometric View (ISO)">
          <svg
            viewBox="0 0 90 90"
            className="w-20 h-20 overflow-visible cursor-pointer drop-shadow-sm"
            onClick={() => setCameraPreset('iso')}
          >
            <title>Isometric View (ISO)</title>
            {/* Top Face */}
            <polygon
              points="45,16 72,30 45,44 18,30"
              fill={activeCameraView === 'top' ? 'var(--fc-accent)' : '#2e2e32'}
              stroke="#4a4a52"
              strokeWidth="1"
              className="hover:fill-[var(--fc-accent)] transition-colors cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                setCameraPreset('top');
              }}
            />
            <text
              x="45"
              y="33"
              textAnchor="middle"
              fontSize="9"
              fontWeight="bold"
              fill={activeCameraView === 'top' ? '#ffffff' : '#e5e7eb'}
              className="pointer-events-none"
            >
              Top
            </text>

            {/* Front Face (Bottom-Left) */}
            <polygon
              points="18,30 45,44 45,72 18,58"
              fill={activeCameraView === 'front' ? 'var(--fc-accent)' : '#242428'}
              stroke="#4a4a52"
              strokeWidth="1"
              className="hover:fill-[var(--fc-accent)] transition-colors cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                setCameraPreset('front');
              }}
            />
            <text
              x="30"
              y="54"
              textAnchor="middle"
              fontSize="9"
              fontWeight="bold"
              fill={activeCameraView === 'front' ? '#ffffff' : '#e5e7eb'}
              className="pointer-events-none"
            >
              Front
            </text>

            {/* Right Face (Bottom-Right) */}
            <polygon
              points="45,44 72,30 72,58 45,72"
              fill={activeCameraView === 'right' ? 'var(--fc-accent)' : '#1b1b1f'}
              stroke="#4a4a52"
              strokeWidth="1"
              className="hover:fill-[var(--fc-accent)] transition-colors cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                setCameraPreset('right');
              }}
            />
            <text
              x="60"
              y="54"
              textAnchor="middle"
              fontSize="9"
              fontWeight="bold"
              fill={activeCameraView === 'right' ? '#ffffff' : '#e5e7eb'}
              className="pointer-events-none"
            >
              Right
            </text>

            {/* 3D Origin Axes emerging from Cube */}
            {/* Z axis (Vertical blue line pointing up) */}
            <line x1="18" y1="58" x2="18" y2="20" stroke="#3b82f6" strokeWidth="2" strokeLinecap="round" />
            <text x="18" y="15" textAnchor="middle" fontSize="9" fontWeight="bold" fill="#3b82f6">
              Z
            </text>

            {/* X axis (Red line pointing down-right) */}
            <line x1="18" y1="58" x2="45" y2="72" stroke="#ef4444" strokeWidth="2" strokeLinecap="round" />
            <text x="50" y="78" textAnchor="middle" fontSize="9" fontWeight="bold" fill="#ef4444">
              X
            </text>

            {/* Y axis (Green line pointing up-left) */}
            <line x1="18" y1="58" x2="8" y2="52" stroke="#10b981" strokeWidth="2" strokeLinecap="round" />
            <text x="4" y="50" textAnchor="middle" fontSize="9" fontWeight="bold" fill="#10b981">
              Y
            </text>
          </svg>
        </div>
      </div>

      {/* =========================================================================
          BOTTOM-RIGHT OBJECT INFO CARD (Only when model is loaded)
      ========================================================================= */}
      {hasModel && modelStats && showObjectCard && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute bottom-3 right-3 z-20 flex flex-col gap-2 w-80 text-xs select-none"
        >
          <div className="bg-fc-layer1 border border-fc-borderStrong border-l-4 border-l-fc-accent rounded-fc-card text-fc-textPrimary p-2.5 transition-all shadow-xl">
            <div className="flex items-center justify-between font-bold text-[11px] text-fc-textPrimary mb-1">
              <span className="truncate pr-2">
                Object name: {(modelMeshRef.current?.name || file?.name || activeModelName || generatedModelName || '').replace(/\.(stl|3mf|obj)$/i, '')}
              </span>
              <div className="flex items-center gap-1.5 text-fc-textMuted shrink-0">
                <button
                  onClick={() => setIsObjectMinimized(!isObjectMinimized)}
                  className="hover:text-fc-textPrimary w-4 h-4 flex items-center justify-center font-bold cursor-pointer"
                  title={isObjectMinimized ? 'Expand' : 'Minimize'}
                >
                  {isObjectMinimized ? '+' : '–'}
                </button>
                <button
                  onClick={() => setShowObjectCard(false)}
                  className="hover:text-fc-textPrimary w-4 h-4 flex items-center justify-center cursor-pointer"
                  title="Close"
                >
                  ✕
                </button>
              </div>
            </div>
            {!isObjectMinimized && (
              <div className="text-[11px] text-fc-textSecondary fc-tabular space-y-0.5">
                <div>
                  Size: {(worldDimensions?.width ?? modelStats.width).toFixed(1)} × {(worldDimensions?.depth ?? modelStats.depth).toFixed(1)} × {(worldDimensions?.height ?? modelStats.height).toFixed(1)} mm
                </div>
                {modelStats.volumeCm3 != null && (
                  <div>
                    Volume: {(modelStats.volumeCm3 * Math.abs(modelMeshRef.current?.matrixWorld.determinant() ?? 1)).toFixed(2)} cm³
                  </div>
                )}
                <div>
                  Triangles: {modelStats.triangles.toLocaleString()}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}));

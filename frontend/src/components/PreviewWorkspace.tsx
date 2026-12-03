import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FEATURES, FEATURE_PRESENTATION, countFeatureSegments, collectLayerSegments, buildBeadGeometry } from '../utils/gcodeGeometry';
import type { FeatureKey, Segment, BeadSegment } from '../utils/gcodeGeometry';
import { GcodeSourcePanel, sourceRange } from './GcodeSourcePanel';
import { loadBuildPlatePresentation } from '../utils/buildPlate';
import { PrintWarningsPanel } from './PrintWarningsPanel';
import { normalizeFindingReport } from '../utils/printFindings';
import type { FindingLocation } from '../types/printFindings';
import {
  Play,
  Pause,
  Printer,
  Layers,
  Clock,
  Weight,
  Flame,
  ArrowRight,
  Eye,
  EyeOff,
  FileCode2,
  FolderOpen,
} from 'lucide-react';

interface PreviewWorkspaceProps {
  sliceResult: any;
  onSendToPrinter: (filename: string) => void;
  isActive?: boolean;
}

type VisibleFeaturesState = Record<FeatureKey, boolean>;

const FEATURE_ORDER: readonly FeatureKey[] = FEATURES;

const FEATURE_COLORS = Object.fromEntries(FEATURES.map(feature =>
  [feature, new THREE.Color(FEATURE_PRESENTATION[feature].color)])) as Record<FeatureKey, THREE.Color>;

function getLayerSegmentsByFeature(meta: any): Record<FeatureKey, Segment[]> {
  if (meta?.paths && typeof meta.paths === 'object') {
    return Object.fromEntries(FEATURES.map(feature =>
      [feature, Array.isArray(meta.paths[feature]) ? meta.paths[feature] : []])) as Record<FeatureKey, Segment[]>;
  }
  return Object.fromEntries(FEATURES.map(feature =>
    [feature, feature === 'outer' && Array.isArray(meta?.contours) ? meta.contours : []])) as Record<FeatureKey, Segment[]>;
}

function disposeObject3D(obj: THREE.Object3D) {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineSegments) {
      child.geometry?.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material?.dispose();
      }
    }
  });
}

function computeModelBounds(sliceResult: any): {
  cx: number;
  cy: number;
  cz: number;
  maxSpan: number;
} | null {
  const layersMeta = sliceResult?.layers_metadata;
  if (!Array.isArray(layersMeta) || layersMeta.length === 0) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < layersMeta.length; i++) {
    const meta = layersMeta[i];
    const zHeight = meta.z_height ?? meta.z ?? (i + 1) * (sliceResult?.config_applied?.layer_height || 0.2);
    if (zHeight < minY) minY = zHeight;
    if (zHeight > maxY) maxY = zHeight;

    const bbox = meta.bbox;
    if (
      bbox &&
      typeof bbox.x_min === 'number' &&
      typeof bbox.x_max === 'number' &&
      typeof bbox.y_min === 'number' &&
      typeof bbox.y_max === 'number' &&
      bbox.x_max >= bbox.x_min &&
      bbox.y_max >= bbox.y_min
    ) {
      if (bbox.x_min < minX) minX = bbox.x_min;
      if (bbox.x_max > maxX) maxX = bbox.x_max;
      if (bbox.y_min < minZ) minZ = bbox.y_min;
      if (bbox.y_max > maxZ) maxZ = bbox.y_max;
    } else {
      const segsByFeature = getLayerSegmentsByFeature(meta);
      for (let f = 0; f < FEATURE_ORDER.length; f++) {
        const segs = segsByFeature[FEATURE_ORDER[f]];
        for (let s = 0; s < segs.length; s++) {
          const seg = segs[s];
          if (!seg || seg.length < 4) continue;
          if (seg[0] < minX) minX = seg[0];
          if (seg[0] > maxX) maxX = seg[0];
          if (seg[2] < minX) minX = seg[2];
          if (seg[2] > maxX) maxX = seg[2];
          if (seg[1] < minZ) minZ = seg[1];
          if (seg[1] > maxZ) maxZ = seg[1];
          if (seg[3] < minZ) minZ = seg[3];
          if (seg[3] > maxZ) maxZ = seg[3];
        }
      }
    }
  }

  if (!isFinite(minX) || !isFinite(maxX) || !isFinite(minZ) || !isFinite(maxZ)) {
    return null;
  }

  const minBedY = 0;
  const sizeX = maxX - minX;
  const sizeY = Math.max(0.2, maxY - minBedY);
  const sizeZ = maxZ - minZ;

  return {
    cx: (minX + maxX) * 0.5,
    cy: (minBedY + maxY) * 0.5,
    cz: (minZ + maxZ) * 0.5,
    maxSpan: Math.max(sizeX, sizeY, sizeZ, 20),
  };
}

export const PreviewWorkspace: React.FC<PreviewWorkspaceProps> = React.memo(({
  sliceResult: incomingResult,
  onSendToPrinter,
  isActive = true,
}) => {
  const plateResults = useMemo(() => Array.isArray(incomingResult?.plate_results)
    ? incomingResult.plate_results : [], [incomingResult]);
  const [selectedPlateFilename, setSelectedPlateFilename] = useState<string | null>(null);
  const sliceResult = plateResults.find((r: any) => r.filename === selectedPlateFilename) || incomingResult;
  const featureCounts = useMemo(() => countFeatureSegments(sliceResult?.layers_metadata || []), [sliceResult]);
  useEffect(() => { setSelectedPlateFilename(null); }, [incomingResult]);
  const totalLayers = sliceResult?.total_layers || 1;
  const hasSliceResult = !!sliceResult;
  const [currentLayer, setCurrentLayer] = useState<number>(totalLayers);
  const [lineScrubPercent, setLineScrubPercent] = useState<number>(100);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [showSource, setShowSource] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  const stabilityReport = useMemo(() => normalizeFindingReport(sliceResult?.stability), [sliceResult]);
  useEffect(() => { setShowWarnings(stabilityReport.findings.length > 0); }, [stabilityReport]);
  const [visibleFeatures, setVisibleFeatures] = useState<VisibleFeaturesState>(() =>
    Object.fromEntries(FEATURES.map(feature => [feature, true])) as VisibleFeaturesState);

  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const orbitRef = useRef<OrbitControls | null>(null);
  const toolpathGroupRef = useRef<THREE.Group | null>(null);
  const layerMeshesRef = useRef<Array<{
    mesh: THREE.Mesh<THREE.BufferGeometry>;
    all: BeadSegment[];
    ordinals: number[];
    indexEnds: Uint32Array;
  }>>([]);
  const nozzleMeshRef = useRef<THREE.Mesh | null>(null);
  const needsRenderRef = useRef<boolean>(true);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const resizeViewportRef = useRef<(() => void) | null>(null);
  const bedGroupRef = useRef<THREE.Group | null>(null);
  const bedPresentationCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isActive) setIsPlaying(false);
    const frame = requestAnimationFrame(() => resizeViewportRef.current?.());
    return () => cancelAnimationFrame(frame);
  }, [isActive, showSource, hasSliceResult]);

  const currentLayerRef = useRef<number>(currentLayer);
  currentLayerRef.current = currentLayer;
  const lineScrubRef = useRef<number>(lineScrubPercent);
  lineScrubRef.current = lineScrubPercent;

  const bedX = sliceResult?.config_applied?.bed_x || 220;
  const bedY = sliceResult?.config_applied?.bed_y || 220;
  const centerX = bedX / 2;
  const centerY = bedY / 2;
  const printerBrand = sliceResult?.printer_brand || sliceResult?.config_applied?.printer_brand || '';
  const printerName = sliceResult?.config_applied?.printer_name || '';
  const plateType = sliceResult?.config_applied?.bed_type || 'Smooth High Temp Plate';

  // 1. Sync currentLayer, scrubber, and playback state when a new sliceResult arrives
  useEffect(() => {
    setIsPlaying(false);
    setCurrentLayer(sliceResult?.total_layers || 1);
    setLineScrubPercent(100);
  }, [sliceResult]);

  // 2. One-Time Three.js Viewport Initialization (with Carbon Build Plate & 3-Point Studio Lighting)
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x161616);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.5, 3000);
    camera.position.set(centerX + 120, 120, centerY + 120);
    camera.lookAt(centerX, 15, centerY);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    rendererRef.current = renderer;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.12;
    orbit.zoomSpeed = 1.15;
    orbit.target.set(centerX, 15, centerY);
    orbit.addEventListener('change', () => {
      needsRenderRef.current = true;
    });
    orbitRef.current = orbit;

    // 3-Point Studio Lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 0.5));

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.1);
    keyLight.position.set(180, 260, 180);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    rimLight.position.set(-160, 140, -140);
    scene.add(rimLight);

    // The shared plate loader supplies exact millimetre geometry and app branding.
    const bedGroup = new THREE.Group();
    scene.add(bedGroup);
    bedGroupRef.current = bedGroup;

    // Front-left X (Red) / Y (Green) Origin Arrows
    const originGroup = new THREE.Group();
    originGroup.position.set(0, 0.06, bedY);

    const xAxisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(24, 0, 0),
    ]);
    const xMat = new THREE.LineBasicMaterial({ color: 0xef4444 });
    originGroup.add(new THREE.Line(xAxisGeo, xMat));

    const xTipGeo = new THREE.ConeGeometry(1.1, 3.2, 12);
    xTipGeo.rotateZ(-Math.PI / 2);
    const xTip = new THREE.Mesh(xTipGeo, new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    xTip.position.set(25, 0, 0);
    originGroup.add(xTip);

    const yAxisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -24),
    ]);
    const yMat = new THREE.LineBasicMaterial({ color: 0x10b981 });
    originGroup.add(new THREE.Line(yAxisGeo, yMat));

    const yTipGeo = new THREE.ConeGeometry(1.1, 3.2, 12);
    yTipGeo.rotateX(-Math.PI / 2);
    const yTip = new THREE.Mesh(yTipGeo, new THREE.MeshBasicMaterial({ color: 0x10b981 }));
    yTip.position.set(0, 0, -25);
    originGroup.add(yTip);

    bedGroup.add(originGroup);

    // Toolpath mesh group
    const toolpaths = new THREE.Group();
    scene.add(toolpaths);
    toolpathGroupRef.current = toolpaths;

    // 3D Brass Extruder Nozzle Indicator (inverted cone pointing down)
    const nozzleGeo = new THREE.ConeGeometry(1.8, 5.5, 16);
    nozzleGeo.rotateX(Math.PI);
    const nozzleMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      metalness: 0.72,
      roughness: 0.26,
    });
    const nozzleMesh = new THREE.Mesh(nozzleGeo, nozzleMat);
    nozzleMesh.visible = false;
    scene.add(nozzleMesh);
    nozzleMeshRef.current = nozzleMesh;

    // Retain the scene across hidden tabs. Showing a tab needs a new frame even
    // when its dimensions match the last visible frame (WebView can discard it).
    const resizeViewport = () => {
      if (!isActiveRef.current || !container.isConnected) return;
      const w = container.clientWidth, h = container.clientHeight;
      if (!(w > 0 && h > 0)) return;
      const ratio = Math.min(window.devicePixelRatio, 1.5);
      if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== w || size.y !== h) renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      needsRenderRef.current = true;
    };
    resizeViewportRef.current = resizeViewport;
    const ro = new ResizeObserver(resizeViewport);
    ro.observe(container);
    const handleVisible = () => { if (document.visibilityState === 'visible') resizeViewport(); };
    const handleRestored = () => { resizeViewport(); needsRenderRef.current = true; };
    window.addEventListener('resize', resizeViewport);
    document.addEventListener('visibilitychange', handleVisible);
    renderer.domElement.addEventListener('webglcontextrestored', handleRestored);
    resizeViewport();

    let animId: number;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      orbit.enabled = isActiveRef.current;
      if (!isActiveRef.current || !container.clientWidth || !container.clientHeight) return;
      const dampingActive = orbit.update();
      if (dampingActive || needsRenderRef.current) {
        renderer.render(scene, camera);
        needsRenderRef.current = false;
      }
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
      window.removeEventListener('resize', resizeViewport);
      document.removeEventListener('visibilitychange', handleVisible);
      renderer.domElement.removeEventListener('webglcontextrestored', handleRestored);
      if (resizeViewportRef.current === resizeViewport) resizeViewportRef.current = null;
      orbit.dispose();
      bedPresentationCleanupRef.current?.();
      bedPresentationCleanupRef.current = null;
      disposeObject3D(bedGroup);
      if (bedGroupRef.current === bedGroup) bedGroupRef.current = null;
      disposeObject3D(toolpaths);
      disposeObject3D(nozzleMesh);
      nozzleMeshRef.current = null;
      toolpathGroupRef.current = null;
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [bedX, bedY, centerX, centerY, hasSliceResult]);

  useEffect(() => {
    const group = bedGroupRef.current;
    if (!group) return;
    const cleanup = loadBuildPlatePresentation({ group, width: bedX, depth: bedY,
      printerBrand, printerName, plateType,
      onChange: () => { needsRenderRef.current = true; } });
    bedPresentationCleanupRef.current = cleanup;
    return () => {
      if (bedPresentationCleanupRef.current === cleanup) {
        cleanup();
        bedPresentationCleanupRef.current = null;
      }
    };
  }, [bedX, bedY, printerBrand, printerName, plateType, hasSliceResult]);

  // 3. Auto-Frame Camera to Sliced Model Center & Bounds whenever sliceResult changes
  useEffect(() => {
    const camera = cameraRef.current;
    const orbit = orbitRef.current;
    if (!camera || !orbit || !sliceResult) return;

    const bounds = computeModelBounds(sliceResult);
    const cx = bounds ? bounds.cx : centerX;
    const cy = bounds ? bounds.cy : 15;
    const cz = bounds ? bounds.cz : centerY;
    const dist = bounds ? Math.max(38, bounds.maxSpan * 1.15) : 120;

    orbit.target.set(cx, cy, cz);
    camera.position.set(cx + dist, cy + dist * 0.72, cz + dist);
    camera.lookAt(cx, cy, cz);
    orbit.update();
    needsRenderRef.current = true;
  }, [sliceResult, bedX, bedY, centerX, centerY]);

  // 4. Playback Animation Loop (0 idle renders when paused)
  useEffect(() => {
    if (!isPlaying) return;

    let rafId: number;
    let lastTick = performance.now();
    const STEP_INTERVAL_MS = 28;

    const tick = (now: number) => {
      if (now - lastTick >= STEP_INTERVAL_MS) {
        lastTick = now;
        const currScrub = lineScrubRef.current;
        const currLayer = currentLayerRef.current;

        if (currScrub < 100) {
          const nextScrub = Math.min(100, currScrub + 2);
          lineScrubRef.current = nextScrub;
          setLineScrubPercent(nextScrub);
        } else if (currLayer < totalLayers) {
          const nextLayer = currLayer + 1;
          currentLayerRef.current = nextLayer;
          lineScrubRef.current = 1;
          setCurrentLayer(nextLayer);
          setLineScrubPercent(1);
        } else {
          setIsPlaying(false);
          return;
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, totalLayers]);

  // Build exact layers once. Playback only changes draw ranges; it never drops
  // layers, stretches their heights, or rebuilds the entire model every frame.
  useEffect(() => {
    const group = toolpathGroupRef.current;
    if (!group) return;
    while (group.children.length) {
      const child = group.children[0];
      disposeObject3D(child);
      group.remove(child);
    }
    layerMeshesRef.current = [];
    if (!sliceResult?.layers_metadata) return;
    const defaultWidth = sliceResult.config_applied?.line_width || 0.45;
    const defaultHeight = sliceResult.config_applied?.layer_height || 0.2;
    for (const layer of sliceResult.layers_metadata) {
      const all = collectLayerSegments(layer, defaultWidth, defaultHeight);
      const ordinals: number[] = [];
      const selected = all.filter((s, i) => {
        if (!visibleFeatures[s.feature]) return false;
        ordinals.push(i);
        return true;
      });
      const data = buildBeadGeometry(selected);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
      const colors = new Float32Array(data.positions.length);
      for (let i = 0; i < data.features.length; i++) {
        const color = FEATURE_COLORS[FEATURES[data.features[i]]];
        colors.set([color.r, color.g, color.b], i * 3);
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
      geometry.computeBoundingSphere();
      const material = new THREE.MeshPhongMaterial({
        vertexColors: true, shininess: 24, specular: 0x222222, side: THREE.FrontSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      group.add(mesh);
      layerMeshesRef.current.push({ mesh, all, ordinals, indexEnds: data.segmentIndexEnds });
    }
    needsRenderRef.current = true;
  }, [sliceResult, visibleFeatures, bedX, bedY]);

  // Keep execution in original G-code order, including supports and role changes.
  useEffect(() => {
    const layers = layerMeshesRef.current;
    const top = Math.min(currentLayer, layers.length) - 1;
    let target: BeadSegment | undefined;
    layers.forEach((layer, i) => {
      layer.mesh.visible = i <= top;
      const printed = i === top ? Math.floor(layer.all.length * lineScrubPercent / 100) : layer.all.length;
      let lo = 0, hi = layer.ordinals.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (layer.ordinals[mid] < printed) lo = mid + 1;
        else hi = mid;
      }
      layer.mesh.geometry.setDrawRange(0, lo ? layer.indexEnds[lo - 1] : 0);
      if (i === top && printed) target = layer.all[printed - 1];
    });
    const nozzle = nozzleMeshRef.current;
    if (nozzle) {
      nozzle.visible = !!target && (lineScrubPercent < 100 || isPlaying);
      if (target) nozzle.position.set(target.points[2], target.zEnd + 2.8, target.points[3]);
    }
    needsRenderRef.current = true;
  }, [sliceResult, currentLayer, lineScrubPercent, visibleFeatures, isPlaying, bedX, bedY]);

  if (!sliceResult) {
    return (
      <div className="h-[calc(100vh-68px)] flex flex-col items-center justify-center bg-fc-canvas text-fc-textSecondary p-8 text-center">
        <Layers className="w-16 h-16 text-fc-textMuted mb-3" />
        <h3 className="text-lg font-bold text-fc-textPrimary">Preview toolpaths</h3>
        <p className="text-xs text-fc-textMuted mt-1 max-w-sm">
          Slice a model in Prepare or open a G-code file to inspect its toolpaths and original commands.
        </p>
        <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('smartprint:open-gcode'))} className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-fc-btn bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg"><FolderOpen className="w-4 h-4" />Open G-code</button>
      </div>
    );
  }

  const currentLayerData = sliceResult.layers_metadata?.[currentLayer - 1];
  const selectSourceLine = (line: number) => {
    const index = sliceResult.layers_metadata?.findIndex((meta: any) => {
      const range = sourceRange(meta);
      return !!range && line >= range[0] && line <= range[1];
    });
    if (index == null || index < 0) return;
    setIsPlaying(false);
    setCurrentLayer(index + 1);
    const metadata = Object.values(sliceResult.layers_metadata[index].path_metadata || {})
      .flatMap((items: any) => Array.isArray(items) ? items : [])
      .filter((entry: any) => Number.isFinite(entry?.[5]));
    if (metadata.length) {
      const reached = metadata.filter((entry: any) => entry[5] <= line).length;
      setLineScrubPercent(Math.round(reached / metadata.length * 100));
    }
  };

  const toggleFeature = (key: FeatureKey) => {
    setVisibleFeatures((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const locateWarning = (location: FindingLocation) => {
    setIsPlaying(false);
    if (location.layer != null) {
      setCurrentLayer(Math.max(1, Math.min(totalLayers, location.layer)));
      setLineScrubPercent(100);
    } else if (location.sourceLine != null) selectSourceLine(location.sourceLine);
    const bounds = location.bounds;
    const camera = cameraRef.current, orbit = orbitRef.current;
    if (bounds && camera && orbit && Object.values(bounds).every(Number.isFinite)) {
      const center = new THREE.Vector3((bounds.min_x + bounds.max_x) / 2, (bounds.min_z + bounds.max_z) / 2,
        (bounds.min_y + bounds.max_y) / 2);
      const span = Math.max(bounds.max_x - bounds.min_x, bounds.max_y - bounds.min_y, bounds.max_z - bounds.min_z, 12);
      const direction = camera.position.clone().sub(orbit.target).normalize();
      if (direction.lengthSq() < .1) direction.set(1, 1, 1).normalize();
      orbit.target.copy(center); camera.position.copy(center).addScaledVector(direction, span * 2.2);
      camera.lookAt(center); orbit.update();
    }
    (window as any).__previewFindingFocus = location;
    needsRenderRef.current = true;
  };

  const handleTogglePlay = () => {
    if (!isPlaying) {
      if (lineScrubPercent >= 100 && currentLayer >= totalLayers) {
        setCurrentLayer(1);
        setLineScrubPercent(1);
      } else if (lineScrubPercent >= 100) {
        setLineScrubPercent(1);
      }
      setIsPlaying(true);
    } else {
      setIsPlaying(false);
    }
  };

  const legendItems = FEATURES.map(key => ({ key, label: FEATURE_PRESENTATION[key].label,
    swatchHex: FEATURE_PRESENTATION[key].color, count: featureCounts[key] }));

  return (
    <div className="h-[calc(100vh-68px)] flex flex-col bg-fc-canvas text-fc-textSecondary overflow-hidden relative select-none">
      <header className="h-11 shrink-0 px-4 border-b border-fc-borderSubtle flex items-center justify-between gap-3 bg-fc-layer1">
        <span className="truncate min-w-0 text-xs text-fc-textSecondary" title={sliceResult.filename}>{sliceResult.original_filename || sliceResult.filename}</span>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" aria-pressed={showWarnings} onClick={() => setShowWarnings(value => !value)}
            className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 border rounded-fc-btn ${stabilityReport.findings.length ? 'border-fc-warning text-fc-warning' : 'border-fc-borderStrong hover:bg-white/5'}`}>
            Print warnings ({stabilityReport.status === 'ready' ? stabilityReport.findings.length : 'Unknown'})
          </button>
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('smartprint:open-gcode'))} className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 border border-fc-borderStrong rounded-fc-btn hover:bg-white/5"><FolderOpen className="w-3.5 h-3.5" />Open G-code</button>
          <button type="button" aria-pressed={showSource} onClick={() => setShowSource((visible) => !visible)} className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 border rounded-fc-btn ${showSource ? 'border-fc-accent text-fc-accentBright bg-fc-accent/10' : 'border-fc-borderStrong hover:bg-white/5'}`}><FileCode2 className="w-3.5 h-3.5" />{showSource ? 'Hide G-code' : 'Show G-code'}</button>
        </div>
      </header>
      <div className="flex flex-1 min-h-0 min-w-0">
      {/* 3D Toolpath Simulation Viewport */}
      <main className="flex-1 min-w-0 relative flex items-center justify-center bg-fc-canvas">
        <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing outline-none" />
        {showWarnings && <aside aria-label="Preview print warnings" className="absolute top-6 right-28 z-20 w-80 max-w-[calc(100%-8rem)] max-h-[calc(100%-8rem)] overflow-y-auto shadow-xl">
          <PrintWarningsPanel report={stabilityReport} onLocate={locateWarning} />
        </aside>}

        {plateResults.length > 1 && (
          <label className="absolute top-6 left-1/2 -translate-x-1/2 z-10 bg-fc-layer1/95 border border-fc-borderStrong rounded-fc-card px-3 py-2 text-xs flex items-center gap-2">
            Plate
            <select
              aria-label="Preview plate"
              value={sliceResult.filename}
              className="bg-fc-layer1 text-fc-textPrimary border border-fc-borderSubtle rounded px-2 py-1"
              onChange={(event) => {
                const result = plateResults.find((r: any) => r.filename === event.target.value);
                if (!result) return;
                setSelectedPlateFilename(result.filename);
                window.dispatchEvent(new CustomEvent('smartprint:preview-plate-selected', { detail: { result } }));
              }}
            >
              {plateResults.map((result: any, i: number) => (
                <option key={result.filename} value={result.filename}>{result.plate_name || `Plate ${i + 1}`}</option>
              ))}
            </select>
          </label>
        )}

        {/* Interactive Feature Color Legend */}
        <div
          data-tour="preview-legend"
          style={{ maxHeight: 'calc(100% - 3rem)' }}
          className="absolute top-6 left-6 z-10 bg-fc-layer1/95 border border-fc-borderStrong rounded-fc-card p-3 shadow-xl text-xs space-y-1 font-medium fc-surface-highlight min-w-[220px] overflow-y-auto"
        >
          <div className="text-fc-textMuted text-[10px] font-mono uppercase pb-1.5 mb-1 border-b border-fc-borderSubtle flex items-center justify-between gap-4">
            <span>Feature Legend</span>
          </div>
          {legendItems.map((item) => {
            const isVisible = visibleFeatures[item.key];
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => toggleFeature(item.key)}
                disabled={item.count === 0}
                data-feature={item.key}
                data-segment-count={item.count}
                aria-label={`${item.label} (${item.count.toLocaleString()} segments)`}
                title={item.count === 0 ? `No ${item.label.toLowerCase()} extrusion in this file` : `Show or hide ${item.label.toLowerCase()}`}
                aria-pressed={isVisible}
                className={`w-full flex items-center justify-between gap-3 px-1.5 py-1 rounded transition-opacity hover:bg-white/5 cursor-pointer text-left ${
                  isVisible && item.count > 0 ? 'opacity-100' : 'opacity-40'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span
                    className="w-3 h-3 rounded shrink-0"
                    style={{ backgroundColor: item.swatchHex }}
                  />
                  <span className="text-fc-textPrimary">{item.label}</span>
                </span>
                <span className="ml-auto fc-tabular text-fc-textMuted">{item.count.toLocaleString()}</span>
                {isVisible ? (
                  <Eye className="w-3.5 h-3.5 text-fc-textMuted shrink-0" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5 text-fc-textMuted shrink-0" />
                )}
              </button>
            );
          })}
        </div>

        {/* Right Vertical Layer Scrubber */}
        <div
          data-tour="preview-layer-slider"
          className="absolute top-6 bottom-28 right-6 z-10 bg-fc-layer1/95 border border-fc-borderStrong rounded-fc-card p-3 shadow-xl flex flex-col items-center justify-between w-20 fc-surface-highlight"
        >
          <div className="text-center fc-tabular">
            <span className="text-[10px] text-fc-textMuted block">LAYER</span>
            <span className="text-fc-accentBright font-bold text-sm fc-tabular">{currentLayer}</span>
            <span className="text-fc-textMuted text-[10px] fc-tabular">/{totalLayers}</span>
          </div>

          <div className="h-64 flex items-center justify-center my-2">
            <input
              type="range"
              aria-label="Preview layer"
              min="1"
              max={totalLayers}
              value={currentLayer}
              onChange={(e) => {
                if (isPlaying) setIsPlaying(false);
                setCurrentLayer(parseInt(e.target.value, 10));
              }}
              className="h-56 -rotate-90 accent-[var(--fc-accent)] cursor-pointer"
            />
          </div>

          <div className="text-center fc-tabular text-[10px] text-fc-textSecondary">
            Z: {currentLayerData ? (currentLayerData.z_height ?? currentLayerData.z).toFixed(2) : (currentLayer * 0.2).toFixed(2)}mm
          </div>
        </div>

        {/* Horizontal Line Scrubber (Simulates G-code print execution on current layer) */}
        <div className="absolute bottom-24 left-6 right-28 z-10 bg-fc-layer1/95 border border-fc-borderStrong px-4 py-2 rounded-fc-card shadow-xl flex items-center gap-3 fc-surface-highlight">
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Pause simulation' : 'Play simulation'}
            title={isPlaying ? 'Pause G-code simulation' : 'Play G-code simulation'}
            className="w-6 h-6 flex items-center justify-center rounded bg-fc-accent/15 hover:bg-fc-accent/25 text-fc-accentBright transition-colors cursor-pointer shrink-0"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          </button>
          <span className="text-[11px] font-mono text-fc-textSecondary shrink-0">Layer progress:</span>
          <input
            type="range"
            min="0"
            max="100"
            value={lineScrubPercent}
            onChange={(e) => {
              if (isPlaying) setIsPlaying(false);
              setLineScrubPercent(parseInt(e.target.value, 10));
            }}
            className="flex-1 accent-[var(--fc-accent)] cursor-pointer"
          />
          <span className="text-[11px] fc-tabular text-fc-accentBright font-bold shrink-0">{lineScrubPercent}%</span>
        </div>

        {/* Bottom Analytics & Print Action Bar */}
        <div className="absolute bottom-6 left-6 right-28 z-10 bg-fc-layer1/95 border border-fc-borderStrong rounded-fc-card p-3 shadow-xl flex flex-wrap items-center justify-between gap-3 fc-surface-highlight">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-fc-info" />
              <div>
                <span className="text-fc-textMuted block text-[10px] font-mono">EST TIME</span>
                <span className="text-fc-textPrimary font-bold fc-tabular">{sliceResult.estimated_time_human || '—'}</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Weight className="w-4 h-4 text-fc-success" />
              <div>
                <span className="text-fc-textMuted block text-[10px] font-mono">WEIGHT & LENGTH</span>
                <span className="text-fc-textPrimary font-bold fc-tabular">
                  {sliceResult.filament_weight_g != null ? `${sliceResult.filament_weight_g}g` : '—'} (
                  {sliceResult.filament_mm != null ? `${(sliceResult.filament_mm / 1000).toFixed(1)}m` : '—'})
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-fc-accentBright" />
              <div>
                <span className="text-fc-textMuted block text-[10px] font-mono">TOTAL LAYERS</span>
                <span className="text-fc-textPrimary font-bold fc-tabular">{sliceResult.total_layers ?? 0} layers</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-fc-danger" />
              <div>
                <span className="text-fc-textMuted block text-[10px] font-mono">PROFILE</span>
                <span className="text-fc-textSecondary font-bold fc-tabular">
                  {sliceResult.config_applied?.filament_type || '—'} (
                  {sliceResult.config_applied?.layer_height != null ? `${sliceResult.config_applied.layer_height}mm` : '—'})
                </span>
              </div>
            </div>
          </div>

          {/* Direct Print Button */}
          <button
            onClick={() => onSendToPrinter(sliceResult.filename)}
            className="flex items-center gap-2 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg px-6 py-2.5 rounded-fc-btn font-sans font-bold text-xs shadow-lg transition-all active:scale-98 cursor-pointer"
          >
            <Printer className="w-4 h-4" /> Print to Marlin Device <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </main>
      {showSource && <GcodeSourcePanel filename={sliceResult.filename} sourceLineCount={sliceResult.source_line_count} layer={currentLayer} layerData={currentLayerData} sliceResult={sliceResult} isActive={isActive} onClose={() => setShowSource(false)} onSelectLine={selectSourceLine} />}
      </div>
    </div>
  );
});

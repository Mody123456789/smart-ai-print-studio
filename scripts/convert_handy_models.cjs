/**
 * scripts/convert_handy_models.cjs
 * Decodes all official OrcaSlicer .drc models into valid binary STL files in uploads/
 */
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const MODELS_DIR = path.join(ROOT_DIR, '.vendor', 'OrcaSlicer', 'resources', 'handy_models');
const CALIB_DIR = path.join(ROOT_DIR, '.vendor', 'OrcaSlicer', 'resources', 'calib');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const DRACO_PATH = path.join(ROOT_DIR, 'frontend', 'node_modules', 'three', 'examples', 'jsm', 'libs', 'draco');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function loadDracoDecoder() {
  const dracoFile = path.join(DRACO_PATH, 'draco_decoder.js');
  const code = fs.readFileSync(dracoFile, 'utf8');
  const m = { exports: {} };
  const fn = new Function('module', 'exports', 'require', '__dirname', '__filename', code);
  fn(m, m.exports, require, DRACO_PATH, dracoFile);
  const dracoModule = m.exports;
  return dracoModule({
    locateFile: (file) => path.join(DRACO_PATH, file)
  });
}

function decodeDrcToBinaryStl(draco, drcPath, outStlPath) {
  const drcBuffer = fs.readFileSync(drcPath);
  const buffer = new draco.DecoderBuffer();
  buffer.Init(new Int8Array(drcBuffer), drcBuffer.byteLength);

  const decoder = new draco.Decoder();
  const mesh = new draco.Mesh();
  const status = decoder.DecodeBufferToMesh(buffer, mesh);

  if (!status.ok()) {
    throw new Error(`Failed to decode DRC file: ${drcPath}`);
  }

  const numFaces = mesh.num_faces();
  const numPoints = mesh.num_points();

  const posAttrId = decoder.GetAttributeId(mesh, draco.POSITION);
  const posAttr = decoder.GetAttribute(mesh, posAttrId);
  const posArray = new draco.DracoFloat32Array();
  decoder.GetAttributeFloatForAllPoints(mesh, posAttr, posArray);

  // Compute bounding box
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < numPoints; i++) {
    const x = posArray.GetValue(i * 3);
    const y = posArray.GetValue(i * 3 + 1);
    const z = posArray.GetValue(i * 3 + 2);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const centerX = (minX + maxX) / 2.0;
  const centerY = (minY + maxY) / 2.0;
  const offsetZ = -minZ;

  // Allocate binary STL buffer
  // 80 bytes header + 4 bytes numFaces + 50 bytes per triangle
  const totalBytes = 84 + numFaces * 50;
  const outBuffer = Buffer.alloc(totalBytes);

  // 80-byte header
  const headerStr = `OrcaSlicer Decoded STL: ${path.basename(drcPath)}`;
  outBuffer.write(headerStr.slice(0, 79), 0, 'utf8');

  // 4-byte face count
  outBuffer.writeUInt32LE(numFaces, 80);

  const face = new draco.DracoInt32Array();
  let byteOffset = 84;

  for (let f = 0; f < numFaces; f++) {
    decoder.GetFaceFromMesh(mesh, f, face);
    const idx0 = face.GetValue(0);
    const idx1 = face.GetValue(1);
    const idx2 = face.GetValue(2);

    const x0 = posArray.GetValue(idx0 * 3) - centerX;
    const y0 = posArray.GetValue(idx0 * 3 + 1) - centerY;
    const z0 = posArray.GetValue(idx0 * 3 + 2) + offsetZ;

    const x1 = posArray.GetValue(idx1 * 3) - centerX;
    const y1 = posArray.GetValue(idx1 * 3 + 1) - centerY;
    const z1 = posArray.GetValue(idx1 * 3 + 2) + offsetZ;

    const x2 = posArray.GetValue(idx2 * 3) - centerX;
    const y2 = posArray.GetValue(idx2 * 3 + 1) - centerY;
    const z2 = posArray.GetValue(idx2 * 3 + 2) + offsetZ;

    // Normal calculation
    const dx1 = x1 - x0;
    const dy1 = y1 - y0;
    const dz1 = z1 - z0;

    const dx2 = x2 - x0;
    const dy2 = y2 - y0;
    const dz2 = z2 - z0;

    let nx = dy1 * dz2 - dz1 * dy2;
    let ny = dz1 * dx2 - dx1 * dz2;
    let nz = dx1 * dy2 - dy1 * dx2;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 1e-9) {
      nx /= len; ny /= len; nz /= len;
    } else {
      nx = 0; ny = 0; nz = 1;
    }

    // Write normal (12 bytes)
    outBuffer.writeFloatLE(nx, byteOffset);
    outBuffer.writeFloatLE(ny, byteOffset + 4);
    outBuffer.writeFloatLE(nz, byteOffset + 8);

    // Write vertex 1 (12 bytes)
    outBuffer.writeFloatLE(x0, byteOffset + 12);
    outBuffer.writeFloatLE(y0, byteOffset + 16);
    outBuffer.writeFloatLE(z0, byteOffset + 20);

    // Write vertex 2 (12 bytes)
    outBuffer.writeFloatLE(x1, byteOffset + 24);
    outBuffer.writeFloatLE(y1, byteOffset + 28);
    outBuffer.writeFloatLE(z1, byteOffset + 32);

    // Write vertex 3 (12 bytes)
    outBuffer.writeFloatLE(x2, byteOffset + 36);
    outBuffer.writeFloatLE(y2, byteOffset + 40);
    outBuffer.writeFloatLE(z2, byteOffset + 44);

    // Attribute byte count (2 bytes uint16 = 0)
    outBuffer.writeUInt16LE(0, byteOffset + 48);

    byteOffset += 50;
  }

  // Cleanup Draco objects
  draco.destroy(face);
  draco.destroy(posArray);
  draco.destroy(mesh);
  draco.destroy(decoder);
  draco.destroy(buffer);

  fs.writeFileSync(outStlPath, outBuffer);
  console.log(`[CONVERTED] ${path.basename(drcPath)} -> ${path.basename(outStlPath)} (${numFaces} triangles, ${(totalBytes / (1024 * 1024)).toFixed(2)} MB)`);
  return { numFaces, numPoints, width: maxX - minX, depth: maxY - minY, height: maxZ - minZ };
}

async function main() {
  console.log('Loading Draco Decoder...');
  const draco = await loadDracoDecoder();
  console.log('Draco decoder initialized successfully.');

  const drcFiles = [
    { src: '3DBenchy.drc', dest: '3DBenchy.stl' },
    { src: '3DBenchy.drc', dest: '3D_Benchy_Calibration.stl' },
    { src: 'calicat.drc', dest: 'calicat.stl' },
    { src: 'OrcaCube_v2.drc', dest: 'OrcaCube_v2.stl' },
    { src: 'Voron_Design_Cube_v7.drc', dest: 'Voron_Design_Cube_v7.stl' },
    { src: 'Stanford_Bunny.drc', dest: 'Stanford_Bunny.stl' },
    { src: 'OrcaToleranceTest.drc', dest: 'OrcaToleranceTest.stl' },
    { src: 'Orca_stringhell.drc', dest: 'Orca_stringhell.stl' },
    { src: 'ksr_fdmtest_v4.drc', dest: 'ksr_fdmtest_v4.stl' },
    { src: 'OrcaPlug_v2.drc', dest: 'OrcaPlug_v2.stl' },
  ];

  for (const item of drcFiles) {
    const fullSrc = path.join(MODELS_DIR, item.src);
    const fullDest = path.join(UPLOADS_DIR, item.dest);
    if (fs.existsSync(fullSrc)) {
      decodeDrcToBinaryStl(draco, fullSrc, fullDest);
    } else {
      console.warn(`[MISSING] Source file not found: ${fullSrc}`);
    }
  }

  // Copy Temperature Tower PLA if present
  const tempTowerSrc = path.join(CALIB_DIR, 'temperature_tower', 'belt_temp_tower_230_190.stl');
  const tempTowerDest = path.join(UPLOADS_DIR, 'Temperature_Tower_PLA.stl');
  if (fs.existsSync(tempTowerSrc)) {
    fs.copyFileSync(tempTowerSrc, tempTowerDest);
    console.log(`[COPIED] Temperature tower -> Temperature_Tower_PLA.stl`);
  } else {
    // Check if another temp tower exists
    const altTempTower = path.join(CALIB_DIR, 'temperature_tower');
    if (fs.existsSync(altTempTower)) {
      const files = fs.readdirSync(altTempTower);
      const stl = files.find(f => f.endsWith('.stl'));
      if (stl) {
        fs.copyFileSync(path.join(altTempTower, stl), tempTowerDest);
        console.log(`[COPIED] Alternate temp tower ${stl} -> Temperature_Tower_PLA.stl`);
      }
    }
  }

  console.log('All OrcaSlicer models converted successfully to uploads/!');
}

main().catch(err => {
  console.error('Conversion failed:', err);
  process.exit(1);
});

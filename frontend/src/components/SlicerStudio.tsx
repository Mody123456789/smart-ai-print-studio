import React, { useState } from 'react';
import { Layers, UploadCloud, Printer, Sparkles, CheckCircle2 } from 'lucide-react';
import { ThreeCanvas } from './ThreeCanvas';

interface SlicerProps {
  onUploadAndSlice: (file: File, profileId: string) => Promise<any>;
  onStartPrint: (filename: string) => void;
}

export const SlicerStudio: React.FC<SlicerProps> = ({ onUploadAndSlice, onStartPrint }) => {
  const [selectedProfile, setSelectedProfile] = useState<string>('pla_020');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isSlicing, setIsSlicing] = useState<boolean>(false);
  const [sliceResult, setSliceResult] = useState<any | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0]);
      setSliceResult(null);
    }
  };

  const handleSlice = async () => {
    if (!selectedFile) return;
    setIsSlicing(true);
    try {
      const res = await onUploadAndSlice(selectedFile, selectedProfile);
      setSliceResult(res);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSlicing(false);
    }
  };

  return (
    <div className="bg-dark-800 border border-dark-600 rounded-xl p-5 shadow-lg flex flex-col justify-between">
      <div className="pb-3 border-b border-dark-700 flex items-center justify-between">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          <Layers className="w-5 h-5 text-cyan-400" /> Embedded OrcaSlicer Studio
        </h2>
        <span className="text-xs text-cyan-300 bg-cyan-950/40 border border-cyan-800/40 px-2.5 py-0.5 rounded-full font-mono">
          Orca Engine Native
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 my-4">
        {/* 3D Visualizer Viewport */}
        <div className="bg-dark-900 border border-dark-700 rounded-xl overflow-hidden relative flex flex-col justify-between">
          <ThreeCanvas file={selectedFile} />
          <div className="absolute top-2 left-2 bg-dark-900/80 backdrop-blur px-2.5 py-1 rounded border border-dark-700 text-xs text-gray-300 font-mono">
            Build Plate: 220 x 220 mm
          </div>
        </div>

        {/* Slicing Controls & Presets */}
        <div className="flex flex-col justify-between space-y-4">
          {/* File Upload Area */}
          <label className="border-2 border-dashed border-dark-600 hover:border-cyan-500 rounded-xl p-4 text-center cursor-pointer transition-all bg-dark-900/50 flex flex-col items-center justify-center">
            <UploadCloud className="w-8 h-8 text-cyan-400 mb-1" />
            <span className="text-xs font-semibold text-gray-200">
              {selectedFile ? selectedFile.name : 'Click to select STL or 3MF model'}
            </span>
            <span className="text-[10px] text-gray-500 mt-0.5">Supports binary & ASCII STL</span>
            <input type="file" accept=".stl,.3mf" onChange={handleFileChange} className="hidden" />
          </label>

          {/* Preset Selector */}
          <div>
            <label className="text-xs font-medium text-gray-300 block mb-1.5">
              Print Quality & Filament Preset:
            </label>
            <select
              value={selectedProfile}
              onChange={(e) => setSelectedProfile(e.target.value)}
              className="w-full bg-dark-900 border border-dark-700 text-xs rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-400 font-medium"
            >
              <option value="pla_020">PLA Standard (0.20mm - 210°C/60°C)</option>
              <option value="pla_012">PLA Fine Detail (0.12mm - 205°C/60°C)</option>
              <option value="petg_020">PETG Structural (0.20mm - 235°C/75°C)</option>
              <option value="abs_020">ABS High Temp (0.20mm - 245°C/100°C)</option>
            </select>
          </div>

          {/* Slicing Feedback Metadata */}
          {sliceResult && (
            <div className="bg-emerald-950/30 border border-emerald-800/40 rounded-lg p-3 text-xs text-emerald-300 space-y-1">
              <div className="flex items-center gap-1.5 font-bold">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" /> Slicing Complete!
              </div>
              <div className="grid grid-cols-2 gap-2 text-gray-300 font-mono text-[11px] pt-1">
                <span>Layers: {sliceResult.layers}</span>
                <span>Filament: {sliceResult.filament_mm} mm</span>
                <span>Est Time: {Math.round(sliceResult.estimated_time_sec / 60)} min</span>
                <span>Profile: {sliceResult.profile_used}</span>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-2">
            <button
              onClick={handleSlice}
              disabled={!selectedFile || isSlicing}
              className="flex-1 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white py-2.5 rounded-lg font-semibold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md shadow-cyan-950/40"
            >
              <Sparkles className="w-4 h-4" />
              {isSlicing ? 'Slicing via Orca...' : 'Slice Model'}
            </button>

            {sliceResult && (
              <button
                onClick={() => onStartPrint(sliceResult.filename)}
                className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-emerald-950/40"
              >
                <Printer className="w-4 h-4" /> Start Print
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useState } from 'react';
import { Flame, Disc, Check } from 'lucide-react';

interface ThermalProps {
  temperatures: {
    tool0: { actual: number; target: number };
    bed: { actual: number; target: number };
  };
  onSetTemperature: (tool0?: number, bed?: number) => void;
}

export const ThermalPanel: React.FC<ThermalProps> = ({ temperatures, onSetTemperature }) => {
  const [targetTool, setTargetTool] = useState<string>('210');
  const [targetBed, setTargetBed] = useState<string>('60');

  return (
    <div className="bg-dark-800 border border-dark-600 rounded-xl p-5 shadow-lg flex flex-col justify-between">
      <div className="pb-3 border-b border-dark-700 flex items-center justify-between">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          <Flame className="w-5 h-5 text-rose-400" /> Temperature & Thermal
        </h2>
        <span className="text-xs text-gray-400 font-mono">PID Regulated</span>
      </div>

      <div className="grid grid-cols-2 gap-4 my-4">
        {/* Hotend Card */}
        <div className="bg-dark-900 border border-dark-700 rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span className="flex items-center gap-1.5 font-medium text-gray-200">
              <Flame className="w-4 h-4 text-rose-400" /> Hotend (Nozzle)
            </span>
            <span className="font-mono">Target: {temperatures.tool0.target}°C</span>
          </div>

          <div className="my-3 text-center">
            <span className="text-3xl font-extrabold text-white font-mono">
              {temperatures.tool0.actual.toFixed(1)}
            </span>
            <span className="text-gray-400 text-sm ml-1 font-mono">°C</span>
          </div>

          {/* Target input */}
          <div className="flex gap-2">
            <input
              type="number"
              value={targetTool}
              onChange={(e) => setTargetTool(e.target.value)}
              className="w-full bg-dark-800 border border-dark-600 rounded px-2.5 py-1 text-xs text-white font-mono focus:outline-none focus:border-rose-400"
              placeholder="Target °C"
            />
            <button
              onClick={() => onSetTemperature(parseFloat(targetTool) || 0, undefined)}
              className="bg-rose-600 hover:bg-rose-500 text-white p-1.5 rounded transition-all"
              title="Set Hotend Temp"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={() => onSetTemperature(0, undefined)}
              className="bg-dark-700 hover:bg-dark-600 text-gray-300 text-xs px-2 py-1 rounded transition-all"
              title="Turn off Hotend"
            >
              Off
            </button>
          </div>
        </div>

        {/* Heated Bed Card */}
        <div className="bg-dark-900 border border-dark-700 rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span className="flex items-center gap-1.5 font-medium text-gray-200">
              <Disc className="w-4 h-4 text-cyan-400" /> Heated Bed
            </span>
            <span className="font-mono">Target: {temperatures.bed.target}°C</span>
          </div>

          <div className="my-3 text-center">
            <span className="text-3xl font-extrabold text-white font-mono">
              {temperatures.bed.actual.toFixed(1)}
            </span>
            <span className="text-gray-400 text-sm ml-1 font-mono">°C</span>
          </div>

          {/* Target input */}
          <div className="flex gap-2">
            <input
              type="number"
              value={targetBed}
              onChange={(e) => setTargetBed(e.target.value)}
              className="w-full bg-dark-800 border border-dark-600 rounded px-2.5 py-1 text-xs text-white font-mono focus:outline-none focus:border-cyan-400"
              placeholder="Target °C"
            />
            <button
              onClick={() => onSetTemperature(undefined, parseFloat(targetBed) || 0)}
              className="bg-cyan-600 hover:bg-cyan-500 text-white p-1.5 rounded transition-all"
              title="Set Bed Temp"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={() => onSetTemperature(undefined, 0)}
              className="bg-dark-700 hover:bg-dark-600 text-gray-300 text-xs px-2 py-1 rounded transition-all"
              title="Turn off Bed"
            >
              Off
            </button>
          </div>
        </div>
      </div>

      {/* Quick Preheats */}
      <div className="flex gap-2 text-xs">
        <button
          onClick={() => onSetTemperature(210, 60)}
          className="flex-1 py-1.5 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded border border-dark-600 font-medium transition-all"
        >
          PLA (210/60)
        </button>
        <button
          onClick={() => onSetTemperature(235, 75)}
          className="flex-1 py-1.5 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded border border-dark-600 font-medium transition-all"
        >
          PETG (235/75)
        </button>
        <button
          onClick={() => onSetTemperature(245, 100)}
          className="flex-1 py-1.5 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded border border-dark-600 font-medium transition-all"
        >
          ABS (245/100)
        </button>
        <button
          onClick={() => onSetTemperature(0, 0)}
          className="py-1.5 px-3 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 rounded border border-rose-800/50 font-medium transition-all"
        >
          Cool Down All
        </button>
      </div>
    </div>
  );
};

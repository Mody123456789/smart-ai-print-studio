import React, { useState } from 'react';
import { ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, MoveUp, MoveDown, Compass } from 'lucide-react';

interface JogProps {
  onJog: (x?: number, y?: number, z?: number, e?: number) => void;
  onHome: (axis?: string) => void;
  position: { x: number; y: number; z: number; e: number };
}

export const JogControls: React.FC<JogProps> = ({ onJog, onHome, position }) => {
  const [step, setStep] = useState<number>(10);
  const steps = [0.1, 1, 10, 50, 100];

  return (
    <div className="bg-dark-800 border border-dark-600 rounded-xl p-5 shadow-lg flex flex-col justify-between">
      <div className="flex items-center justify-between pb-3 border-b border-dark-700">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          <Compass className="w-5 h-5 text-cyan-400" /> Motion & Jog
        </h2>
        {/* Step Selector */}
        <div className="flex bg-dark-900 rounded-lg p-0.5 border border-dark-700 text-xs">
          {steps.map((s) => (
            <button
              key={s}
              onClick={() => setStep(s)}
              className={`px-2.5 py-1 rounded font-medium transition-all ${
                step === s ? 'bg-cyan-600 text-white shadow' : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              {s}mm
            </button>
          ))}
        </div>
      </div>

      {/* Axis Controls Grid */}
      <div className="grid grid-cols-2 gap-6 my-4">
        {/* X/Y Control Pad */}
        <div className="flex flex-col items-center justify-center">
          <span className="text-xs font-mono text-gray-400 mb-2">X/Y Plane</span>
          <div className="grid grid-cols-3 gap-2">
            <div />
            <button
              onClick={() => onJog(undefined, step)}
              className="p-3 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded-lg transition-all border border-dark-600 active:scale-95 flex items-center justify-center"
              title={`Y +${step}`}
            >
              <ArrowUp className="w-5 h-5" />
            </button>
            <div />

            <button
              onClick={() => onJog(-step)}
              className="p-3 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded-lg transition-all border border-dark-600 active:scale-95 flex items-center justify-center"
              title={`X -${step}`}
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <button
              onClick={() => onHome('X Y')}
              className="p-3 bg-cyan-900/40 hover:bg-cyan-600/30 text-cyan-300 rounded-lg transition-all border border-cyan-700/50 active:scale-95 flex items-center justify-center"
              title="Home X & Y"
            >
              <Home className="w-5 h-5" />
            </button>
            <button
              onClick={() => onJog(step)}
              className="p-3 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded-lg transition-all border border-dark-600 active:scale-95 flex items-center justify-center"
              title={`X +${step}`}
            >
              <ArrowRight className="w-5 h-5" />
            </button>

            <div />
            <button
              onClick={() => onJog(undefined, -step)}
              className="p-3 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded-lg transition-all border border-dark-600 active:scale-95 flex items-center justify-center"
              title={`Y -${step}`}
            >
              <ArrowDown className="w-5 h-5" />
            </button>
            <div />
          </div>
        </div>

        {/* Z Axis & Extruder */}
        <div className="flex flex-col justify-around space-y-4">
          <div>
            <span className="text-xs font-mono text-gray-400 block mb-1">Z Height</span>
            <div className="flex gap-2">
              <button
                onClick={() => onJog(undefined, undefined, step)}
                className="flex-1 py-2.5 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded-lg border border-dark-600 transition-all flex items-center justify-center gap-1 active:scale-95 text-xs font-semibold"
              >
                <MoveUp className="w-4 h-4 text-cyan-400" /> Z +{step}
              </button>
              <button
                onClick={() => onHome('Z')}
                className="p-2.5 bg-dark-700 hover:bg-dark-600 text-cyan-300 rounded-lg border border-dark-600 transition-all"
                title="Home Z"
              >
                <Home className="w-4 h-4" />
              </button>
              <button
                onClick={() => onJog(undefined, undefined, -step)}
                className="flex-1 py-2.5 bg-dark-700 hover:bg-dark-600 text-gray-200 rounded-lg border border-dark-600 transition-all flex items-center justify-center gap-1 active:scale-95 text-xs font-semibold"
              >
                <MoveDown className="w-4 h-4 text-cyan-400" /> Z -{step}
              </button>
            </div>
          </div>

          <div>
            <span className="text-xs font-mono text-gray-400 block mb-1">Extruder</span>
            <div className="flex gap-2">
              <button
                onClick={() => onJog(undefined, undefined, undefined, 5)}
                className="flex-1 py-2 bg-dark-700 hover:bg-dark-600 text-emerald-300 rounded-lg border border-dark-600 text-xs font-medium transition-all"
              >
                Extrude 5mm
              </button>
              <button
                onClick={() => onJog(undefined, undefined, undefined, -5)}
                className="flex-1 py-2 bg-dark-700 hover:bg-dark-600 text-amber-300 rounded-lg border border-dark-600 text-xs font-medium transition-all"
              >
                Retract 5mm
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Real-time coordinates */}
      <div className="bg-dark-900 rounded-lg p-3 border border-dark-700 grid grid-cols-4 gap-2 text-center font-mono text-xs">
        <div>
          <span className="text-gray-500 block">X</span>
          <span className="text-cyan-400 font-bold">{position.x.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500 block">Y</span>
          <span className="text-cyan-400 font-bold">{position.y.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500 block">Z</span>
          <span className="text-cyan-400 font-bold">{position.z.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500 block">E</span>
          <span className="text-gray-400 font-bold">{position.e.toFixed(2)}</span>
        </div>
      </div>
    </div>
  );
};

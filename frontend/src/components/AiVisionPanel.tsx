import React from 'react';
import { Eye, ShieldAlert, ShieldCheck, Video, VideoOff } from 'lucide-react';

interface AiVisionProps {
  aiStatus: {
    enabled: boolean;
    risk: number;
    raw_risk: number;
    halted: boolean;
    detections: any[];
  };
  onToggleAi: (enabled: boolean) => void;
}

export const AiVisionPanel: React.FC<AiVisionProps> = ({ aiStatus, onToggleAi }) => {
  const riskPct = Math.round((aiStatus.risk || 0) * 100);
  const isHighRisk = riskPct >= 55;
  const isMediumRisk = riskPct >= 35 && riskPct < 55;

  return (
    <div className="bg-dark-800 border border-dark-600 rounded-xl p-5 shadow-lg flex flex-col justify-between">
      <div className="pb-3 border-b border-dark-700 flex items-center justify-between">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          <Eye className="w-5 h-5 text-cyan-400" /> Obico AI Vision & Safety
        </h2>
        <div className="flex items-center gap-2">
          <button
            onClick={() => onToggleAi(!aiStatus.enabled)}
            className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-all ${
              aiStatus.enabled
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'bg-dark-700 text-gray-400 border border-dark-600'
            }`}
          >
            {aiStatus.enabled ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5" />}
            {aiStatus.enabled ? 'AI Guard Active' : 'AI Guard Disabled'}
          </button>
        </div>
      </div>

      {/* Video Feed with HUD */}
      <div className="relative my-4 rounded-xl overflow-hidden bg-black border border-dark-700 aspect-video flex items-center justify-center shadow-inner">
        <img
          src="/api/ai/stream"
          alt="Live Camera AI Stream"
          className="w-full h-full object-contain"
          onError={(e) => {
            // Placeholder when camera is inactive or loading
            (e.target as HTMLElement).style.display = 'none';
          }}
        />

        {/* Failure Detection Overlay Alert */}
        {aiStatus.halted && (
          <div className="absolute inset-0 bg-rose-950/80 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center animate-pulse">
            <ShieldAlert className="w-12 h-12 text-rose-400 mb-2" />
            <h3 className="text-lg font-bold text-white uppercase tracking-wider">
              Safety Interlock Triggered!
            </h3>
            <p className="text-xs text-rose-200 mt-1 max-w-xs">
              Print failure detected. AI supervision requested a host-stream pause. Check the printer state; accepted moves may finish.
            </p>
          </div>
        )}
      </div>

      {/* AI Radar Risk Meter */}
      <div className="bg-dark-900 border border-dark-700 rounded-lg p-3">
        <div className="flex items-center justify-between text-xs mb-1.5">
          <span className="text-gray-400 flex items-center gap-1">
            {isHighRisk ? (
              <ShieldAlert className="w-4 h-4 text-rose-400" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            )}
            Failure Risk Probability
          </span>
          <span
            className={`font-mono font-bold ${
              isHighRisk ? 'text-rose-400' : isMediumRisk ? 'text-amber-400' : 'text-emerald-400'
            }`}
          >
            {riskPct}%
          </span>
        </div>

        {/* Progress Bar */}
        <div className="w-full h-2 bg-dark-700 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              isHighRisk ? 'bg-rose-500' : isMediumRisk ? 'bg-amber-500' : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.min(100, Math.max(2, riskPct))}%` }}
          />
        </div>
      </div>
    </div>
  );
};

import React from 'react';
import { OrientationData } from '../types';

interface HUDProps {
  orientation: OrientationData;
  isCalibrated: boolean;
}

const HUD: React.FC<HUDProps> = ({ orientation, isCalibrated }) => {
  const { pitch, roll } = orientation;

  // Vertical Center Target: 0,0
  const isPitchCentered = Math.abs(pitch) < 2;
  const isRollCentered = Math.abs(roll) < 2;

  const pitchHeight = Math.min(100, Math.max(0, 50 + (pitch / 30) * 50));
  const rollWidth = Math.min(100, Math.max(0, 50 + (roll / 30) * 50));

  return (
    <div className="relative w-full h-full flex items-center justify-center overflow-hidden bg-transparent select-none font-mono pb-[40px]">
      {/* MISSION: Padding bottom ensures software nav bars don't obscure telemetry */}
      
      {/* Dynamic Telemetry Bars */}
      <div className="absolute inset-0 pointer-events-none border-[1px] border-white/5 m-12">
        {/* Pitch Bar (Vertical Left) */}
        <div className="absolute left-0 top-0 bottom-0 w-1 bg-white/5">
          <div 
            className={`absolute w-full transition-all duration-75 ${isPitchCentered ? 'bg-green-500 shadow-[0_0_10px_rgba(34,197,94,0.5)]' : 'bg-cyan-500'}`}
            style={{ height: '4px', top: `${pitchHeight}%`, transform: 'translateY(-50%)' }}
          />
        </div>
        
        {/* Roll Bar (Horizontal Top) */}
        <div className="absolute top-0 left-0 right-0 h-1 bg-white/5">
          <div 
            className={`absolute h-full transition-all duration-75 ${isRollCentered ? 'bg-green-500 shadow-[0_0_10px_rgba(34,197,94,0.5)]' : 'bg-cyan-500'}`}
            style={{ width: '4px', left: `${rollWidth}%`, transform: 'translateX(-50%)' }}
          />
        </div>
      </div>

      {/* Tiny Center Crosshair */}
      <div className="relative pointer-events-none">
        <div className={`w-3 h-[1px] ${isCalibrated ? 'bg-green-500' : 'bg-white/20'} absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2`} />
        <div className={`h-3 w-[1px] ${isCalibrated ? 'bg-green-500' : 'bg-white/20'} absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2`} />
      </div>

      {/* Numerical Values */}
      <div className="absolute top-16 left-16">
        <div className="text-[10px] text-zinc-600 uppercase mb-1 tracking-widest">PITCH_AXIS</div>
        <div className={`text-lg font-bold ${isPitchCentered ? 'text-green-500 drop-shadow-[0_0_5px_rgba(34,197,94,0.3)]' : 'text-white/80'}`}>
          {pitch.toFixed(1)}°
        </div>
      </div>

      <div className="absolute top-16 right-16 text-right">
        <div className="text-[10px] text-zinc-600 uppercase mb-1 tracking-widest">ROLL_AXIS</div>
        <div className={`text-lg font-bold ${isRollCentered ? 'text-green-500 drop-shadow-[0_0_5px_rgba(34,197,94,0.3)]' : 'text-white/80'}`}>
          {roll.toFixed(1)}°
        </div>
      </div>
    </div>
  );
};

export default HUD;
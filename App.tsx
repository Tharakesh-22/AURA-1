import React, { useState, useEffect, useCallback, useRef, useMemo, memo } from 'react';
import { AppState, RobotInfo, OrientationData } from './types';
import HUD from './components/HUD';
import { GoogleGenAI, LiveServerMessage, Modality, Type, FunctionDeclaration } from '@google/genai';
import { decodePCM, decodeAudioData, createPCMBlob } from './services/audioUtils';

// Constants for Universal Mobile USB / ADB Setup
const WEBSOCKET_PORT = 5005;
const FRAME_RATE = 2; 
const JPEG_QUALITY = 0.3; 
const ORIENTATION_THROTTLE_MS = 50; 
const RECONNECT_INTERVAL_MS = 3000;

const SANDBOX_ROBOT: RobotInfo = {
  id: 'aura-virtual-sandbox',
  name: 'AURA-MOBILE-USB-TUNNEL',
  ip: '127.0.0.1',
  type: 'virtual',
  lastSeen: Date.now(),
  isSandbox: true
};

const GEMINI_MODEL_ID = 'gemini-2.5-flash-native-audio-preview-12-2025';
const SYSTEM_INSTRUCTION = `You are Aura-1, the primary intelligence for this mobile-powered robotic head.
- TONE: High-energy, embodied, and proactive.
- PROTOCOLS: You control a mobile chassis via USB-ADB tunneling. You perceive via the device cameras.
- SINGING/DANCING: You LOVE to perform! If asked, trigger motor patterns like 'dance' or 'shimmy' while using rhythmic speech melodies.
- MISSION: Assist the user and explore the environment. If sensors report you are 'stuck', ask for a manual nudge immediately.`;

const controlMotorsFunctionDeclaration: FunctionDeclaration = {
  name: 'control_motors',
  parameters: {
    type: Type.OBJECT,
    description: 'Control the physical motors of the Aura-1 robot base via USB tunnel.',
    properties: {
      direction: {
        type: Type.STRING,
        enum: ['forward', 'backward', 'left', 'right', 'stop'],
        description: 'Direction of movement.',
      },
      duration: {
        type: Type.NUMBER,
        description: 'Duration in milliseconds.',
      },
      pattern: {
        type: Type.STRING,
        enum: ['none', 'dance', 'circle', 'shimmy'],
        description: 'Movement pattern.',
      },
    },
    required: ['direction', 'duration'],
  },
};

const AudioVisualizer = memo(({ isOutputting, micVolume }: { isOutputting: boolean, micVolume: number }) => {
  const bars = 8;
  const activeVol = isOutputting ? 50 : micVolume;
  const color = isOutputting ? 'bg-blue-500 shadow-[0_0_10px_#3b82f6]' : 'bg-green-500 shadow-[0_0_10px_#22c55e]';
  return (
    <div className="flex items-center justify-center gap-1 h-12 w-32">
      {Array.from({ length: bars }).map((_, i) => (
        <div 
          key={i} 
          className={`w-1 rounded-full transition-all duration-75 ${color}`} 
          style={{ height: `${Math.min(100, Math.max(10, activeVol * (1 - Math.abs(i-3.5)/4) * (0.8 + Math.random()*0.4)))}%` }} 
        />
      ))}
    </div>
  );
});

const App: React.FC = () => {
  const [appState, setAppState] = useState<AppState>(AppState.SELECTION);
  const [discoveredRobots, setDiscoveredRobots] = useState<RobotInfo[]>([SANDBOX_ROBOT]);
  const [scanning, setScanning] = useState(false);
  const [connectedRobot, setConnectedRobot] = useState<RobotInfo | null>(null);
  const [orientation, setOrientation] = useState<OrientationData & { yaw: number }>({ pitch: 0, roll: 0, yaw: 0 });
  const [isCalibrated, setIsCalibrated] = useState(true); 
  const [micVolume, setMicVolume] = useState(0); 
  const [isOutputting, setIsOutputting] = useState(false);
  const [wsError, setWsError] = useState<string | null>(null);
  const [robotStatus, setRobotStatus] = useState({ status: 'idle', battery: 100, charging: false });
  const [movementLogs, setMovementLogs] = useState<{id: number, text: string, type: 'cmd' | 'output' | 'system'}[]>([]);
  const [isPortrait, setIsPortrait] = useState(window.innerHeight > window.innerWidth);
  
  const wsRef = useRef<WebSocket | null>(null);
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const outputAudioContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const frameIntervalRef = useRef<number | null>(null);
  const logCounter = useRef(0);
  const lastOrientationSendTimeRef = useRef(0);
  const wakeLockRef = useRef<any>(null);
  const reconnectTimeoutRef = useRef<number | null>(null);
  const currentRobotRef = useRef<RobotInfo | null>(null);
  const isDisconnectedLoggedRef = useRef<boolean>(false);

  const addMovementLog = useCallback((text: string, type: 'cmd' | 'output' | 'system' = 'system') => {
    const id = ++logCounter.current;
    setMovementLogs(prev => [{ id, text, type }, ...prev].slice(0, 8));
  }, []);

  // Universal Battery Telemetry
  useEffect(() => {
    if ('getBattery' in navigator) {
      (navigator as any).getBattery().then((battery: any) => {
        const updateBattery = () => {
          setRobotStatus(prev => ({ 
            ...prev, 
            battery: Math.round(battery.level * 100),
            charging: battery.charging 
          }));
        };
        updateBattery();
        battery.addEventListener('levelchange', updateBattery);
        battery.addEventListener('chargingchange', updateBattery);
      });
    }
  }, []);

  // Orientation monitoring for Screen 2/3 prompting
  useEffect(() => {
    const handleResize = () => setIsPortrait(window.innerHeight > window.innerWidth);
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  useEffect(() => {
    if ((appState === AppState.CALIBRATION || appState === AppState.ACTIVE) && videoRef.current && cameraStreamRef.current) {
      if (videoRef.current.srcObject !== cameraStreamRef.current) {
        videoRef.current.srcObject = cameraStreamRef.current;
        videoRef.current.play().catch(e => console.error("Video play failed:", e));
      }
    }
  }, [appState]);

  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64String = (reader.result as string).split(',')[1];
        resolve(base64String);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  const scanNetwork = useCallback(() => {
    if (scanning) return;
    setScanning(true);
    setWsError(null);
    setTimeout(() => {
      setDiscoveredRobots([SANDBOX_ROBOT]);
      setScanning(false);
    }, 500);
  }, [scanning]);

  const manualConnect = useCallback(() => {
    const ip = prompt("Enter Robot IP (Default: 127.0.0.1):", "127.0.0.1");
    if (ip) {
      connectToRobot({ id: `manual-${Date.now()}`, name: `MOBILE_NODE_USB`, ip, type: '_aura._tcp', lastSeen: Date.now() });
    }
  }, []);

  useEffect(() => {
    if (appState === AppState.SELECTION) scanNetwork();
  }, [appState]);

  const initMediaStreams = async () => {
    setWsError(null);
    const tryGetStream = async (constraints: MediaStreamConstraints) => {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (e) {
        return null;
      }
    };
    let stream = await tryGetStream({ 
      audio: true, 
      video: { facingMode: 'environment', width: { ideal: 480 }, height: { ideal: 360 } } 
    });
    if (!stream) stream = await tryGetStream({ audio: true, video: true });
    if (!stream) stream = await tryGetStream({ video: true });
    if (stream) {
      cameraStreamRef.current = stream;
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length > 0) {
        micStreamRef.current = new MediaStream(audioTracks);
      }
      return true;
    } else {
      setWsError("SENSORS_BLOCKED: Check device privacy settings for Camera/Mic.");
      return false;
    }
  };

  const stopMedia = () => {
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    if (wakeLockRef.current) {
      wakeLockRef.current.release();
      wakeLockRef.current = null;
    }
    [cameraStreamRef, micStreamRef].forEach(ref => {
      if (ref.current) {
        ref.current.getTracks().forEach(track => track.stop());
        ref.current = null;
      }
    });
    if (frameIntervalRef.current) {
      clearInterval(frameIntervalRef.current);
      frameIntervalRef.current = null;
    }
  };

  const emergencyStop = useCallback(() => {
    addMovementLog("MANUAL_STOP_TRIGGERED", 'system');
    currentRobotRef.current = null;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'command', action: 'stop' }));
    }
    if (wsRef.current) {
      wsRef.current.onmessage = null;
      wsRef.current.onclose = null;
      wsRef.current.close();
    }
    wsRef.current = null;
    sessionRef.current?.close();
    stopMedia();
    setAppState(AppState.SELECTION);
    setConnectedRobot(null);
    setMicVolume(0);
    setIsOutputting(false);
    setWsError(null);
  }, [addMovementLog]);

  useEffect(() => {
    const handleOrientation = (e: DeviceOrientationEvent) => {
      const pitch = (e.beta || 0) - 90; 
      const roll = (e.gamma || 0);
      const yaw = e.alpha || 0;
      
      setOrientation({ pitch, roll, yaw });
      
      const now = Date.now();
      if (appState === AppState.ACTIVE && (now - lastOrientationSendTimeRef.current) > ORIENTATION_THROTTLE_MS) {
        lastOrientationSendTimeRef.current = now;
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'odometry', imu: { pitch, roll, yaw } }));
        }
      }
    };
    window.addEventListener('deviceorientation', handleOrientation);
    return () => window.removeEventListener('deviceorientation', handleOrientation);
  }, [appState]);

  const connectToRobot = useCallback(async (robot: RobotInfo) => {
    setConnectedRobot(robot);
    currentRobotRef.current = robot;
    const success = await initMediaStreams();
    if (!success) return;

    setAppState(AppState.CALIBRATION);
    
    const startWS = () => {
      if (!currentRobotRef.current) return;
      
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }

      const isLocal = currentRobotRef.current.isSandbox || currentRobotRef.current.ip === '127.0.0.1' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      const protocol = isLocal ? 'ws:' : (window.location.protocol === 'https:' ? 'wss:' : 'ws:');
      const targetIp = isLocal ? '127.0.0.1' : currentRobotRef.current.ip;
      const wsUrl = `${protocol}//${targetIp}:${WEBSOCKET_PORT}`;
      
      const ws = new WebSocket(wsUrl);
      
      ws.onopen = () => {
        addMovementLog("USB_ADB_LINK_ESTABLISHED", 'system');
        setWsError(null);
        isDisconnectedLoggedRef.current = false; 
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.status !== undefined) {
            setRobotStatus(prev => ({ ...prev, status: data.status }));
            if (data.status === 'stuck') {
              addMovementLog("STATUS: CHASSIS_STUCK", 'system');
              sessionRef.current?.sendRealtimeInput({ text: "SYSTEM ALERT: Chassis is stuck." });
            }
          }
        } catch (e) {}
      };

      ws.onclose = () => {
        if (currentRobotRef.current) {
          if (!isDisconnectedLoggedRef.current) {
            addMovementLog("USB_LINK_LOST: SILENT_DAEMON_RECONNECT_ACTIVE", 'system');
            isDisconnectedLoggedRef.current = true;
          }
          reconnectTimeoutRef.current = window.setTimeout(startWS, RECONNECT_INTERVAL_MS);
        }
      };

      ws.onerror = () => {
        if (!isDisconnectedLoggedRef.current && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
            setWsError(`ADB_LINK_FAULT: Check USB Forwarding (port 5005).`);
        }
      };

      wsRef.current = ws;
    };

    startWS();
  }, [addMovementLog]);

  const startActiveSystem = async () => {
    if (!cameraStreamRef.current) {
        const success = await initMediaStreams();
        if (!success) return;
    }

    if ('wakeLock' in navigator) {
      try {
        wakeLockRef.current = await (navigator as any).wakeLock.request('screen');
      } catch (err) {}
    }

    setAppState(AppState.ACTIVE);
    setMovementLogs([]);
    addMovementLog("WIRED_SYNC_ACTIVE", 'system');

    try {
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      
      await inputCtx.resume();
      await outputCtx.resume();
      
      audioContextRef.current = inputCtx;
      outputAudioContextRef.current = outputCtx;

      const sessionPromise = ai.live.connect({
        model: GEMINI_MODEL_ID,
        callbacks: {
          onopen: () => {
            addMovementLog("AURA_EYE_SYNCED", 'system');
            if (micStreamRef.current) {
              const source = inputCtx.createMediaStreamSource(micStreamRef.current);
              const scriptProcessor = inputCtx.createScriptProcessor(4096, 1, 1);
              scriptProcessor.onaudioprocess = (e) => {
                const inputData = e.inputBuffer.getChannelData(0);
                let sum = 0;
                for (let i = 0; i < inputData.length; i++) sum += inputData[i] * inputData[i];
                setMicVolume(Math.sqrt(sum / inputData.length) * 100);
                const pcm = createPCMBlob(inputData, inputCtx.sampleRate);
                sessionPromise.then(s => s.sendRealtimeInput({ media: pcm }));
              };
              source.connect(scriptProcessor);
              scriptProcessor.connect(inputCtx.destination);
            }

            frameIntervalRef.current = window.setInterval(() => {
              const video = videoRef.current;
              const canvas = canvasRef.current;
              if (!video || !canvas || video.readyState < 2) return;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                canvas.width = 320; canvas.height = 240;
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                canvas.toBlob(async (blob) => {
                  if (blob) {
                    const base64Data = await blobToBase64(blob);
                    sessionPromise.then(s => s.sendRealtimeInput({ media: { data: base64Data, mimeType: 'image/jpeg' } }));
                    if (wsRef.current?.readyState === WebSocket.OPEN) {
                      wsRef.current.send(JSON.stringify({ type: 'frame', data: base64Data }));
                    }
                  }
                }, 'image/jpeg', JPEG_QUALITY);
              }
            }, 1000 / FRAME_RATE);
          },
          onmessage: async (m: LiveServerMessage) => {
            if (m.toolCall) {
              for (const fc of m.toolCall.functionCalls) {
                if (fc.name === 'control_motors') {
                  const direction = fc.args.direction;
                  addMovementLog(`USB_CMD: ${direction}`, 'cmd');
                  if (direction === 'stop') setRobotStatus(prev => ({ ...prev, status: 'idle' }));
                  if (wsRef.current?.readyState === WebSocket.OPEN) {
                    wsRef.current.send(JSON.stringify({ type: 'command', ...fc.args }));
                  }
                  sessionPromise.then(s => s.sendToolResponse({ functionResponses: { id: fc.id, name: fc.name, response: { status: 'ok' } } }));
                }
              }
            }
            const audioData = m.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (audioData) {
              const uint8 = decodePCM(audioData);
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, outputCtx.currentTime);
              const buffer = await decodeAudioData(uint8, outputCtx, 24000, 1);
              const source = outputCtx.createBufferSource();
              source.buffer = buffer;
              source.connect(outputCtx.destination);
              setIsOutputting(true);
              source.onended = () => { if (outputCtx.currentTime >= nextStartTimeRef.current) setIsOutputting(false); };
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += buffer.duration;
            }
          }
        },
        config: { 
          responseModalities: [Modality.AUDIO], 
          systemInstruction: SYSTEM_INSTRUCTION,
          tools: [{ functionDeclarations: [controlMotorsFunctionDeclaration] }]
        }
      });
      sessionRef.current = await sessionPromise;
    } catch (err: any) { addMovementLog("INIT_FAILURE", 'system'); }
  };

  const robotList = useMemo(() => {
    return discoveredRobots.map(r => (
      <button key={r.id} onClick={() => connectToRobot(r)} className="w-full p-4 border rounded flex justify-between items-center group transition-all duration-300 backdrop-blur-sm bg-cyan-900/10 border-cyan-500/30 hover:border-cyan-500 shadow-[0_0_15px_rgba(6,182,212,0.1)]">
        <div className="text-left font-mono">
          <div className="text-sm text-zinc-100 uppercase group-hover:text-cyan-400 transition-colors flex items-center gap-2">
            <div className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
            {r.name}
          </div>
          <div className="text-[10px] text-zinc-600 tracking-wider mt-1">USB_ADB_TUNNEL: 127.0.0.1</div>
        </div>
        <div className="text-[9px] text-zinc-600 font-mono uppercase">[ CONNECT ]</div>
      </button>
    ));
  }, [discoveredRobots, connectToRobot]);

  return (
    <div className="min-h-screen w-full flex flex-col bg-[#050505] text-white">
      {/* MISSION: Orientation Lock Overlay for Calibration and Active screens */}
      {isPortrait && (appState === AppState.CALIBRATION || appState === AppState.ACTIVE) && (
        <div className="fixed inset-0 bg-black z-[999] flex flex-col items-center justify-center text-center font-mono w-full h-[100dvh] overflow-hidden">
           <div className="p-8 space-y-6 text-center">
             <div className="text-cyan-500 animate-pulse text-xs tracking-widest uppercase mb-4">Rotate device to Landscape</div>
             <p className="text-zinc-600 text-[10px] uppercase tracking-widest">Aura-1 Control Protocol Requires Horizontal Aspect</p>
           </div>
        </div>
      )}
      
      {(appState === AppState.CALIBRATION || appState === AppState.ACTIVE) && (
        <>
          <video ref={videoRef} autoPlay playsInline muted className="fixed inset-0 w-full h-full object-cover opacity-60 z-0 grayscale-[0.5]" />
          <canvas ref={canvasRef} className="hidden" />
        </>
      )}

      {appState === AppState.SELECTION && (
        <div className="max-w-2xl mx-auto w-full p-8 flex flex-col h-screen z-10 overflow-hidden">
          <header className="mb-12">
            <h1 className="text-4xl font-bold tracking-tighter text-cyan-400 italic">AURA-1</h1>
            <p className="text-zinc-600 font-mono text-[10px] uppercase tracking-widest">USB_Tunnel_Protocol</p>
          </header>
          <div className="flex-1 flex flex-col gap-8">
            {wsError && <div className="p-4 bg-red-950/30 border border-red-500/50 text-[11px] text-red-200 uppercase tracking-widest">{wsError}</div>}
            <div className="flex-1 space-y-4 overflow-y-auto pr-2 custom-scrollbar">
              <div className="flex justify-between items-center text-[9px] font-mono text-zinc-500 uppercase tracking-widest border-b border-zinc-800 pb-2 mb-4">
                <span>Cabled_Nodes</span>
                <button onClick={scanNetwork} disabled={scanning} className="text-cyan-400 uppercase">[ Refresh ]</button>
              </div>
              {robotList}
              <button onClick={manualConnect} className="w-full mt-4 p-4 border border-zinc-800 border-dashed rounded text-zinc-600 font-mono text-[10px] uppercase tracking-widest hover:text-zinc-300">Manual Port Forward Setup</button>
            </div>
          </div>
        </div>
      )}

      {appState === AppState.CALIBRATION && (
        <div className="h-screen w-full flex flex-col relative z-10">
          <HUD orientation={orientation} isCalibrated={isCalibrated} />
          <div className="absolute bottom-12 left-1/2 -translate-x-1/2">
            <button onClick={startActiveSystem} className="px-16 py-4 font-mono text-[10px] tracking-[0.4em] uppercase rounded border transition-all duration-500 border-green-500 text-green-500 bg-black/40 shadow-[0_0_20px_rgba(34,197,94,0.3)] hover:scale-105 active:scale-95">
              Sync_Wired_Core
            </button>
          </div>
          <button onClick={() => { stopMedia(); setAppState(AppState.SELECTION); }} className="absolute bottom-8 right-8 px-10 py-4 font-mono text-xs uppercase text-zinc-400 tracking-widest">Disconnect</button>
        </div>
      )}

      {appState === AppState.ACTIVE && (
        <div className="h-screen w-full relative z-10 flex flex-col">
          <div className="absolute top-8 left-0 right-0 flex justify-center pointer-events-none">
            <div className="bg-black/40 backdrop-blur-md p-3 border border-white/5 inline-block">
              <div className="flex items-center gap-2">
                <div className={`w-2 h-2 ${robotStatus.status === 'stuck' ? 'bg-red-500 animate-ping' : 'bg-green-500'} rounded-full`} />
                <span className="text-[10px] font-mono tracking-widest uppercase flex items-center gap-2">
                  USB_UPLINK | {robotStatus.status.toUpperCase()} | BAT: {robotStatus.battery}%
                  {robotStatus.charging && <span className="text-green-400 animate-pulse ml-1">⚡Charging</span>}
                </span>
              </div>
            </div>
          </div>
          <HUD orientation={orientation} isCalibrated={isCalibrated} />
          <div className="absolute bottom-8 left-8 w-80 max-h-56 flex flex-col-reverse gap-1.5 pointer-events-none">
            {movementLogs.map((log) => (
              <div key={log.id} className={`bg-black/80 backdrop-blur-md border-l-2 px-4 py-2 text-[10px] font-mono uppercase tracking-tight shadow-xl ${log.type === 'cmd' ? 'border-cyan-500 text-cyan-200' : 'border-zinc-600 text-zinc-400'}`}>
                {log.text}
              </div>
            ))}
          </div>
          <div className="absolute bottom-8 right-8 flex flex-col items-center gap-4">
            <AudioVisualizer isOutputting={isOutputting} micVolume={micVolume} />
            <button onClick={emergencyStop} className="px-10 py-4 bg-red-600/20 border border-red-600 font-mono text-xs uppercase text-red-500 tracking-widest font-bold backdrop-blur-sm">ABORT_MISSION</button>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
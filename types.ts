
export enum AppState {
  SELECTION = 'SELECTION',
  CALIBRATION = 'CALIBRATION',
  ACTIVE = 'ACTIVE'
}

export interface RobotInfo {
  id: string;
  name: string;
  ip: string;
  type: string;
  lastSeen: number;
  isSandbox?: boolean;
}

export interface OrientationData {
  pitch: number; // Beta
  roll: number;  // Gamma
}

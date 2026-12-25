export const supportsNativeAudioRouting = false;

export function isCallingAvailable(): boolean {
  return true;
}

export function configureLiveKitGlobals(): void {
  // Browsers provide WebRTC globals natively; no registration is required.
}

export async function startCallAudio(_kind: 'voice' | 'video'): Promise<void> {
  // Audio playback is attached through livekit-client on the web.
}

export async function stopCallAudio(): Promise<void> {}

export async function setCallSpeakerEnabled(_enabled: boolean): Promise<void> {}

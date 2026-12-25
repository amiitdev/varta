import { Platform } from 'react-native';
import Constants from 'expo-constants';

type LiveKitModule = typeof import('@livekit/react-native');
let cachedModule: LiveKitModule | null = null;
let attempted = false;

/** Expo Go cannot load the custom native WebRTC/LiveKit module. */
export function isCallingAvailable(): boolean {
  if (Platform.OS === 'web') return true;
  const isExpoGo =
    Constants.executionEnvironment === 'storeClient' ||
    (Constants as { appOwnership?: string | null }).appOwnership === 'expo';
  return !isExpoGo;
}

function loadLiveKit(): LiveKitModule | null {
  if (cachedModule) return cachedModule;
  if (!isCallingAvailable()) return null;
  try {
    cachedModule = require('@livekit/react-native') as LiveKitModule;
  } catch (error) {
    console.warn('[call] LiveKit native module unavailable:', error);
    cachedModule = null;
  }
  return cachedModule;
}

export function configureLiveKitGlobals(): void {
  if (attempted) return;
  attempted = true;
  if (Platform.OS === 'web') return;
  try {
    loadLiveKit()?.registerGlobals();
  } catch (error) {
    console.warn('[call] Could not register LiveKit globals:', error);
  }
}

export async function startCallAudio(kind: 'voice' | 'video'): Promise<void> {
  const lk = loadLiveKit();
  if (!lk) return;
  try {
    await lk.AudioSession.configureAudio({
      android: {
        preferredOutputList:
          kind === 'video'
            ? ['speaker', 'earpiece', 'headset', 'bluetooth']
            : ['earpiece', 'speaker', 'headset', 'bluetooth'],
        audioTypeOptions: lk.AndroidAudioTypePresets.communication,
      },
      ios: { defaultOutput: kind === 'video' ? 'speaker' : 'earpiece' },
    });
  } catch (error) {
    console.warn('[call] Could not configure audio session:', error);
  }
  try {
    await lk.AudioSession.startAudioSession();
  } catch (error) {
    console.warn('[call] Could not start audio session:', error);
  }
}

export async function stopCallAudio(): Promise<void> {
  try {
    await loadLiveKit()?.AudioSession.stopAudioSession();
  } catch (error) {
    console.warn('[call] Could not stop audio session:', error);
  }
}

export const supportsNativeAudioRouting = Platform.OS !== 'web';

export async function setCallSpeakerEnabled(enabled: boolean): Promise<void> {
  const lk = loadLiveKit();
  if (!lk) return;
  try {
    const outputs = await lk.AudioSession.getAudioOutputs();
    if (Platform.OS === 'ios') {
      const target = enabled ? 'force_speaker' : 'default';
      if (outputs.includes(target)) await lk.AudioSession.selectAudioOutput(target);
      return;
    }
    const preferred = enabled
      ? ['speaker', 'headset', 'bluetooth', 'earpiece']
      : ['earpiece', 'headset', 'bluetooth', 'speaker'];
    const target = preferred.find((output) => outputs.includes(output));
    if (target) await lk.AudioSession.selectAudioOutput(target);
  } catch (error) {
    console.warn('[call] Could not change audio output:', error);
  }
}

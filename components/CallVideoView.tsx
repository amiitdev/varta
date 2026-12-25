import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { VideoView } from '@livekit/react-native';
import type { VideoTrack } from 'livekit-client';

interface CallVideoViewProps {
  track: VideoTrack | null;
  style?: StyleProp<ViewStyle>;
  mirror?: boolean;
}

/**
 * Native LiveKit video surface (uses the react-native-webrtc RTCView under the
 * hood). The web counterpart lives in CallVideoView.web.tsx.
 */
export function CallVideoView({ track, style, mirror = false }: CallVideoViewProps) {
  if (!track) return null;
  return (
    <VideoView
      videoTrack={track}
      style={StyleSheet.flatten(style) as ViewStyle | undefined}
      objectFit="cover"
      mirror={mirror}
      zOrder={mirror ? 1 : 0}
    />
  );
}

import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import type { VideoTrack } from 'livekit-client';

interface CallVideoViewProps {
  track: VideoTrack | null;
  style?: StyleProp<ViewStyle>;
  mirror?: boolean;
}

/** Web video surface: attaches a livekit-client track to a DOM <video>. */
export function CallVideoView({ track, style, mirror = false }: CallVideoViewProps) {
  const containerRef = useRef<any>(null);

  useEffect(() => {
    const container = containerRef.current as any;
    if (!container || !track) return;
    const element = track.attach() as any;
    element.style.width = '100%';
    element.style.height = '100%';
    element.style.objectFit = 'cover';
    element.style.transform = mirror ? 'scaleX(-1)' : 'none';
    element.setAttribute('playsinline', 'true');
    element.setAttribute('autoplay', 'true');
    container.innerHTML = '';
    container.appendChild(element);
    return () => {
      try {
        track.detach(element);
      } catch {
        // Track was already cleaned up.
      }
      element.remove?.();
    };
  }, [track, mirror]);

  if (!track) return null;
  return (
    <View
      ref={containerRef}
      style={[{ overflow: 'hidden', backgroundColor: '#000000' }, style] as any}
    />
  );
}

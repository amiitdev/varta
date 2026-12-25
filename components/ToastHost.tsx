import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radius, createThemedStyles } from '../lib/theme';
import { subscribeToasts, type ToastKind, type ToastPayload } from '../lib/toast';
import { useTheme } from '../lib/ThemeContext';

const ICONS: Record<ToastKind, keyof typeof Ionicons.glyphMap> = {
  success: 'checkmark-circle',
  error: 'alert-circle',
  info: 'information-circle',
};

export function ToastHost() {
  useTheme();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const anim = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return subscribeToasts((next) => {
      if (timer.current) clearTimeout(timer.current);
      setToast(next);
      anim.setValue(0);
      Animated.spring(anim, { toValue: 1, useNativeDriver: false, damping: 18, stiffness: 180 }).start();
      timer.current = setTimeout(() => {
        Animated.timing(anim, { toValue: 0, duration: 180, useNativeDriver: false }).start(() => setToast(null));
      }, next.durationMs ?? 2800);
    });
  }, [anim]);

  if (!toast) return null;
  const tint = toast.kind === 'success' ? colors.success : toast.kind === 'error' ? colors.danger : colors.primaryText;
  const bg = toast.kind === 'success' ? colors.successSoft : toast.kind === 'error' ? colors.dangerSoft : colors.primarySoft;

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: insets.top + 8 }]}>
      <Animated.View
        style={[
          styles.toast,
          { backgroundColor: bg, borderColor: tint },
          { opacity: anim, transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-18, 0] }) }] },
        ]}
      >
        <Ionicons name={ICONS[toast.kind]} size={20} color={tint} />
        <View style={styles.textWrap}>
          {toast.title ? <Text style={[styles.title, { color: tint }]} numberOfLines={1}>{toast.title}</Text> : null}
          <Text style={styles.message} numberOfLines={3}>{toast.message}</Text>
        </View>
        <Pressable onPress={() => setToast(null)} hitSlop={8}><Ionicons name="close" size={18} color={colors.textMuted} /></Pressable>
      </Animated.View>
    </View>
  );
}

const styles = createThemedStyles(() => ({
  wrap: { position: 'absolute', left: 12, right: 12, zIndex: 9999, alignItems: 'center' },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%', maxWidth: 520, paddingHorizontal: 12, paddingVertical: 10, borderRadius: radius.md, borderWidth: 1, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  textWrap: { flex: 1, gap: 2 },
  title: { fontSize: 13, fontWeight: '800' },
  message: { fontSize: 13, lineHeight: 18, color: colors.text },
}));

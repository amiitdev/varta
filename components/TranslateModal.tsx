import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';

import {
  LANGUAGES,
  languageName,
  translateText,
  type TranslationResult,
} from '../lib/translate';
import { showToast } from '../lib/toast';
import { colors, createThemedStyles, radius } from '../lib/theme';
import { useModalSafeArea } from '../lib/useModalSafeArea';

export interface TranslateModalProps {
  visible: boolean;
  text: string;
  initialTargetLanguage: string;
  autoTranslate: boolean;
  onTargetLanguageChange: (code: string) => void;
  onAutoTranslateChange: (enabled: boolean) => void;
  onClose: () => void;
}

/** Translate any message into any supported language (source auto-detected). */
export function TranslateModal({
  visible,
  text,
  initialTargetLanguage,
  autoTranslate,
  onTargetLanguageChange,
  onAutoTranslateChange,
  onClose,
}: TranslateModalProps) {
  const [target, setTarget] = useState(initialTargetLanguage);
  const [result, setResult] = useState<TranslationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const safeArea = useModalSafeArea();

  useEffect(() => {
    if (visible) {
      setTarget(initialTargetLanguage);
      setPickerOpen(false);
      setError(null);
    }
  }, [visible, initialTargetLanguage]);

  const runTranslation = useCallback(async (sourceText: string, language: string) => {
    if (!sourceText.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const translated = await translateText(sourceText, language);
      setResult(translated);
    } catch (unexpected) {
      setError(
        unexpected instanceof Error ? unexpected.message : 'Could not translate this message.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible || !text.trim()) return;
    void runTranslation(text, target);
  }, [visible, text, target, runTranslation]);

  async function copyTranslation() {
    if (!result?.text) return;
    try {
      await Clipboard.setStringAsync(result.text);
      showToast('Translation copied.', 'success', 'Copied');
    } catch {
      showToast('Could not copy translation.', 'error', 'Copy failed');
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close translator"
        />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Ionicons name="language-outline" size={20} color={colors.primaryText} />
            <Text style={styles.title} maxFontSizeMultiplier={1.1}>Translate</Text>
            <Pressable
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close translator"
              hitSlop={8}
            >
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={[styles.scrollContent, { paddingBottom: safeArea.bottom + 16 }]}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={styles.sectionLabel} maxFontSizeMultiplier={1}>Original</Text>
            <View style={styles.card}>
              <Text style={styles.originalText} maxFontSizeMultiplier={1.15}>{text}</Text>
              {result?.sourceLanguage ? (
                <Text style={styles.detectedLabel} maxFontSizeMultiplier={1.1}>
                  Detected: {languageName(result.sourceLanguage)}
                </Text>
              ) : null}
            </View>

            <View style={styles.targetRow}>
              <Text style={[styles.sectionLabel, styles.targetLabel]} maxFontSizeMultiplier={1}>
                Translate to
              </Text>
              <Pressable
                style={({ pressed }) => [styles.languageButton, pressed && styles.pressed]}
                onPress={() => setPickerOpen((open) => !open)}
                accessibilityRole="button"
              >
                <Text style={styles.languageButtonText} maxFontSizeMultiplier={1.1} numberOfLines={1}>
                  {languageName(target)}
                </Text>
                <Ionicons
                  name={pickerOpen ? 'chevron-up' : 'chevron-down'}
                  size={15}
                  color={colors.primaryText}
                />
              </Pressable>
            </View>

            {pickerOpen ? (
              <View style={styles.languagePickerBox}>
                <ScrollView
                  style={styles.languageList}
                  contentContainerStyle={styles.languageListContent}
                  nestedScrollEnabled
                  keyboardShouldPersistTaps="handled"
                >
                  {LANGUAGES.filter((item) => item.code !== 'auto').map((lang) => (
                    <Pressable
                      key={lang.code}
                      style={({ pressed }) => [
                        styles.languageChip,
                        lang.code === target && styles.languageChipActive,
                        pressed && styles.pressed,
                      ]}
                      onPress={() => {
                        setTarget(lang.code);
                        onTargetLanguageChange(lang.code);
                        setPickerOpen(false);
                      }}
                      accessibilityRole="button"
                    >
                      <Text
                        style={[
                          styles.languageChipText,
                          lang.code === target && styles.languageChipTextActive,
                        ]}
                        maxFontSizeMultiplier={1}
                      >
                        {lang.name}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}

            <Text style={styles.sectionLabel} maxFontSizeMultiplier={1}>Translation</Text>
            <View style={styles.card}>
              {loading ? (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color={colors.primaryText} />
                  <Text style={styles.loadingText} maxFontSizeMultiplier={1.1}>Translating…</Text>
                </View>
              ) : error ? (
                <Text style={styles.errorText} maxFontSizeMultiplier={1.1}>{error}</Text>
              ) : (
                <>
                  <Text style={styles.translatedText} maxFontSizeMultiplier={1.15}>
                    {result?.text ?? ''}
                  </Text>
                  {result ? (
                    <Pressable
                      style={({ pressed }) => [styles.copyButton, pressed && styles.pressed]}
                      onPress={() => void copyTranslation()}
                      accessibilityRole="button"
                    >
                      <Ionicons name="copy-outline" size={14} color={colors.primaryText} />
                      <Text style={styles.copyText} maxFontSizeMultiplier={1}>Copy translation</Text>
                    </Pressable>
                  ) : null}
                </>
              )}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <View style={styles.autoText}>
              <Text style={styles.autoTitle} maxFontSizeMultiplier={1.1}>Auto-translate messages</Text>
              <Text style={styles.autoDescription} maxFontSizeMultiplier={1}>
                Show translations under incoming messages automatically.
              </Text>
            </View>
            <Switch
              value={autoTranslate}
              onValueChange={onAutoTranslateChange}
              trackColor={{ false: colors.surfaceRaised, true: colors.primary }}
              thumbColor={autoTranslate ? colors.textOnPrimary : colors.textMuted}
              accessibilityLabel="Toggle automatic translation"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = createThemedStyles(() => ({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.65)' },
  backdrop: StyleSheet.absoluteFill,
  sheet: {
    height: '90%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
    borderBottomWidth: 0,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  title: { flex: 1, fontSize: 17, fontWeight: '800', color: colors.text },
  closeButton: {
    width: 30,
    height: 30,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 16 },
  sectionLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    color: colors.textMuted,
    marginTop: 10,
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  card: {
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 8,
  },
  originalText: { fontSize: 14, lineHeight: 20, color: colors.text },
  detectedLabel: { fontSize: 11, color: colors.primaryText, fontWeight: '600' },
  targetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 10,
  },
  targetLabel: { marginTop: 0, marginBottom: 0, flexShrink: 1 },
  languageButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: '58%',
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  languageButtonText: { fontSize: 12.5, fontWeight: '700', color: colors.primaryText },
  languagePickerBox: {
    marginTop: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    overflow: 'hidden',
  },
  languageList: { height: 140 },
  languageListContent: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 8 },
  languageChip: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  languageChipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  languageChipText: { fontSize: 11.5, color: colors.textMuted },
  languageChipTextActive: { color: colors.primaryText, fontWeight: '700' },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  loadingText: { fontSize: 12.5, color: colors.textMuted },
  translatedText: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: colors.text },
  errorText: { fontSize: 12.5, color: colors.danger },
  copyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    marginTop: 2,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.primarySoft,
  },
  copyText: { fontSize: 11.5, fontWeight: '700', color: colors.primaryText },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  autoText: { flex: 1, gap: 2 },
  autoTitle: { fontSize: 13, fontWeight: '700', color: colors.text },
  autoDescription: { fontSize: 11, lineHeight: 15, color: colors.textMuted },
  pressed: { opacity: 0.7 },
}));

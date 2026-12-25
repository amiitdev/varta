import { ActivityIndicator, View } from 'react-native';

import { colors, createThemedStyles } from '../lib/theme';
import { useTheme } from '../lib/ThemeContext';

/**
 * Landing route. The root layout's redirect guard sends authenticated users to
 * `(tabs)` and everyone else to `(auth)/login`.
 */
export default function Index() {
  useTheme();
  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color={colors.primary} />
    </View>
  );
}

const styles = createThemedStyles(() => ({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
}));

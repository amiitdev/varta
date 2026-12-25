import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { colors } from '../lib/theme';

/**
 * Landing route. The root layout's redirect guard sends authenticated users to
 * `(tabs)` and everyone else to `(auth)/login`.
 */
export default function Index() {
  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color={colors.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
});

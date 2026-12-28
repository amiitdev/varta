import type { ComponentProps } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Tabs } from 'expo-router/js-tabs';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors } from '../../lib/theme';
import { useTheme } from '../../lib/ThemeContext';

export default function TabsLayout() {
  useTheme();
  const insets = useSafeAreaInsets();
  const tabBarHeight = 60 + insets.bottom;
  const renderTabIcon = (focused: boolean, name: ComponentProps<typeof Ionicons>['name']) => (
    <View
      style={{
        width: 54,
        height: 30,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: focused ? colors.primarySoft : 'transparent',
      }}
    >
      <Ionicons name={name} size={22} color={focused ? colors.primaryText : colors.textMuted} />
    </View>
  );

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primaryText,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          height: tabBarHeight,
          paddingTop: 4,
          paddingBottom: Math.max(insets.bottom, 6),
        },
        tabBarLabel: ({ color, children }) => (
          <Text style={{ fontSize: 11, fontWeight: '600', color }} maxFontSizeMultiplier={1.1}>
            {children}
          </Text>
        ),
        tabBarIconStyle: {
          marginTop: 2,
        },
        sceneStyle: {
          backgroundColor: colors.background,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Chats',
          tabBarIcon: ({ focused }) => renderTabIcon(focused, focused ? 'chatbubbles' : 'chatbubbles-outline'),
        }}
      />
      <Tabs.Screen
        name="calls"
        options={{
          title: 'Calls',
          tabBarIcon: ({ focused }) => renderTabIcon(focused, focused ? 'call' : 'call-outline'),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ focused }) => renderTabIcon(focused, focused ? 'settings' : 'settings-outline'),
        }}
      />
    </Tabs>
  );
}

import React, { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '@/theme';

/** Case à cocher et son texte (JP 30/12) : toute la zone se touche, l'état est annoncé par le lecteur d'écran. */
export default function CheckRow({
  checked,
  onToggle,
  children,
  accessibilityLabel,
}: {
  checked: boolean;
  onToggle: () => void;
  children: ReactNode;
  accessibilityLabel: string;
}) {
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="checkbox"
      aria-checked={checked}
      accessibilityLabel={accessibilityLabel}
      style={[styles.row, checked && styles.rowOn]}
    >
      <Ionicons
        name={checked ? 'checkbox' : 'square-outline'}
        size={24}
        color={checked ? colors.moss : colors.ink2}
      />
      <View style={{ flex: 1, minWidth: 0, gap: 8 }}>{children}</View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hair,
    backgroundColor: colors.paper,
  },
  rowOn: { borderColor: colors.moss, backgroundColor: colors.mossTint },
});

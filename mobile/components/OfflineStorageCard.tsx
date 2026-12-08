import React, { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Button from '@/components/Button';
import Card from '@/components/Card';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  STORAGE_MODULES,
  freeComfortSpace,
  measureStorage,
  useStorageUsage,
} from '@/services/offline/storageBudget';
import { offlineDateParams } from '@/services/offline/syncStatus';
import { confirmDialog, notify } from '@/utils/dialogs';

type T = (key: string, options?: Record<string, unknown>) => string;

const KB = 1024;
const MB = 1024 * 1024;
const GB = 1024 * MB;

/**
 * D-HL-36 (JP 08/12) — taille lisible : Ko (entiers) jusqu'à 1 Mo, puis Mo à une décimale, Go au-delà de 1 Go ;
 * séparateur décimal de la langue (virgule en français).
 */
export function formatBytes(bytes: number, t: T, language: string): string {
  const fr = language.toLowerCase().startsWith('fr');
  const dec = (v: number) => {
    const s = v.toFixed(1);
    return fr ? s.replace('.', ',') : s;
  };
  const b = Math.max(0, bytes);
  if (b < MB) return t('offline.storage.units.kb', { value: String(b === 0 ? 0 : Math.max(1, Math.round(b / KB))) });
  if (b < GB) return t('offline.storage.units.mb', { value: dec(b / MB) });
  return t('offline.storage.units.gb', { value: dec(b / GB) });
}

/**
 * D-HL-36 (JP 08/12, lot OFF-6, contrat 07_12_2026/06 §7) — carte « Stockage » de l'écran « Synchronisation » : espace
 * occupé par Shephr hors ligne (total et par module), PDF lisibles hors ligne, espace libre du téléphone, niveau du
 * budget adaptatif (D-HL-34), pause du préchargement des cours, et « Libérer l'espace » (tout le CONFORT — jamais la
 * file, les saisies, le Message de Bertoua ni les listes). Aucune requête réseau : fonctionne hors ligne.
 */
export default function OfflineStorageCard() {
  const { t, language } = useLanguage();
  const { me } = useAuth();
  const userId = me?.id ?? null;
  const published = useStorageUsage();
  const usage = published && published.ownerId === userId ? published : null;
  const [measuring, setMeasuring] = useState(false);
  const [freeing, setFreeing] = useState(false);

  const refresh = useCallback(async () => {
    if (!userId) return;
    setMeasuring(true);
    try {
      await measureStorage(userId);
    } finally {
      setMeasuring(false);
    }
  }, [userId]);

  // À chaque affichage de l'écran (et au changement de compte : `refresh` change) : nouvelle mesure, sans réseau.
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const size = (b: number) => formatBytes(b, t, language);

  const onFree = async () => {
    if (!userId || freeing) return;
    const ok = await confirmDialog(
      t('offline.storage.freeTitle'),
      t('offline.storage.freeConfirm'),
      t('offline.storage.freeAction'),
    );
    if (!ok) return;
    setFreeing(true);
    try {
      const freed = await freeComfortSpace(userId);
      notify(t('offline.storage.title'), t('offline.storage.freed', { size: size(freed) }));
      await measureStorage(userId);
    } finally {
      setFreeing(false);
    }
  };

  if (!userId) return null;

  const paused = usage?.preloadPausedUntil ? offlineDateParams(usage.preloadPausedUntil) : null;
  const level = usage?.level ?? 'unknown';
  const levelKey = level === 'unknown' ? 'normal' : level;

  return (
    <Card style={styles.card}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>{t('offline.storage.title')}</Text>
        {measuring ? <ActivityIndicator size="small" color={colors.moss} /> : null}
      </View>
      {!usage ? (
        <Text style={styles.muted}>{t('offline.storage.measuring')}</Text>
      ) : (
        <>
          <Text style={styles.body}>{t('offline.storage.used', { size: size(usage.totalBytes_offline) })}</Text>
          {STORAGE_MODULES.filter((m) => usage.byModule[m] > 0).map((m) => (
            <Text key={m} style={styles.line}>
              {t('offline.storage.moduleLine', {
                module: t(`offline.storage.modules.${m}`),
                size: size(usage.byModule[m]),
              })}
            </Text>
          ))}
          {usage.comfort.pdfCount > 0 ? (
            <Text style={styles.line}>
              {t('offline.storage.pdfLine', { count: usage.comfort.pdfCount, size: size(usage.comfort.pdf) })}
            </Text>
          ) : null}
          <Text style={styles.body}>
            {usage.freeBytes == null
              ? t('offline.storage.freeUnknown')
              : t('offline.storage.free', { size: size(usage.freeBytes) })}
          </Text>
          <Text style={[styles.muted, level === 'minimal' || level === 'reduced' ? styles.warn : null]}>
            {t(`offline.storage.level.${levelKey}`, { size: size(usage.budget) })}
          </Text>
          {paused ? <Text style={styles.muted}>{t('offline.storage.pausedUntil', { date: paused.date })}</Text> : null}
        </>
      )}
      <Button
        label={t('offline.storage.freeAction')}
        variant="soft"
        onPress={() => void onFree()}
        disabled={freeing || !usage}
        loading={freeing}
        fullWidth
        height={46}
        style={styles.button}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 16, padding: 16, gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontFamily: fonts.sans, fontSize: 15, fontWeight: '600', color: colors.ink },
  body: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink, lineHeight: 20 },
  line: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink2, lineHeight: 19, paddingLeft: 8 },
  muted: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
  warn: { color: colors.clay },
  button: { marginTop: 4 },
});

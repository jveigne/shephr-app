import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Button from '@/components/Button';
import Card from '@/components/Card';
import SelectField from '@/components/SelectField';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { appointAssemblyLeader, listAssemblyMembers, type AssemblyMember, type AssemblyUnit } from '@/services/assemblyApi';
import { useNetworkStatus } from '@/services/offline/network';
import { confirmDialog, notify } from '@/utils/dialogs';

type Choice = { id: string; name: string };

/**
 * JP 29/12 : un dirigeant nomme dirigeant un membre de SON assemblée. Il s'ajoute à la suite des autres, le principal ne
 * change pas. Réseau requis : c'est un droit d'accès, jamais mis en file d'attente.
 */
export default function AppointLeaderSheet({ unit, onClose, onDone }: { unit: AssemblyUnit; onClose: () => void; onDone: () => void }) {
  const { t } = useLanguage();
  const net = useNetworkStatus();
  const [members, setMembers] = useState<Choice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [pick, setPick] = useState<Choice | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let alive = true;
    listAssemblyMembers(unit.id)
      .then((list: AssemblyMember[]) => {
        if (alive) setMembers(list.filter((m) => m.active && !m.isLeader).map((m) => ({ id: m.id, name: m.fullName })));
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [unit.id]);

  const onSubmit = async () => {
    if (!pick) return;
    const ok = await confirmDialog(
      t('assemblyLife.appoint.title'),
      t('assemblyLife.appoint.confirm', { name: pick.name, unit: unit.name }),
      t('assemblyLife.appoint.submit'),
    );
    if (!ok) return;
    setSending(true);
    try {
      await appointAssemblyLeader(unit.id, pick.id);
      onDone();
    } catch (e: any) {
      notify(
        t('common.appName'),
        !e?.response ? t('offline.onlineOnlyHint') : e.response.data?.message ?? t('assemblyLife.appoint.failed'),
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <View style={styles.backdrop}>
      <Card style={styles.sheet}>
        <Text style={styles.title}>{t('assemblyLife.appoint.title')}</Text>
        <Text style={styles.hint}>{t('assemblyLife.appoint.hint')}</Text>
        {failed ? (
          <Text style={styles.hint}>{t('assemblyLife.appoint.failed')}</Text>
        ) : members === null ? (
          <Text style={styles.hint}>{t('common.loading')}</Text>
        ) : members.length === 0 ? (
          <Text style={styles.hint}>{t('assemblyLife.appoint.none')}</Text>
        ) : (
          <SelectField label={t('assemblyLife.appoint.person')} options={members} pick={pick} onChange={setPick} inline />
        )}
        <View style={styles.actions}>
          <Button label={t('common.cancel')} variant="ghost" onPress={onClose} height={46} style={{ flex: 1 }} />
          <Button
            label={t('assemblyLife.appoint.submit')}
            onPress={onSubmit}
            loading={sending}
            disabled={sending || !pick || !net.online}
            height={46}
            style={{ flex: 1 }}
          />
        </View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(20,18,14,0.45)' },
  sheet: { padding: 18, gap: 10 },
  title: { fontFamily: fonts.serif, fontSize: 21, color: colors.ink },
  hint: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, lineHeight: 18 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8 },
});

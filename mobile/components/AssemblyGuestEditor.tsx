import React, { useState } from 'react';
import { View, Text, StyleSheet, Modal, Pressable, KeyboardAvoidingView, Platform } from 'react-native';
import Card from '@/components/Card';
import Chip from '@/components/Chip';
import Field from '@/components/Field';
import Label from '@/components/Label';
import Button from '@/components/Button';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  assemblyErrorMessage,
  createAssemblyGuest,
  updateAssemblyGuest,
  type AssemblyGuest,
  type AssemblyGuestKind,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useNetworkStatus } from '@/services/offline/network';
import { localRef } from '@/services/offline/lotKit';
import { addLocalGuest, normalizeGuestName } from '@/services/offline/assemblyLocal';
import { notify } from '@/utils/dialogs';

const KINDS: AssemblyGuestKind[] = ['FRERE', 'INVITE'];

/**
 * Personne renvoyée par l'éditeur : fiche du serveur (renommée, ou déjà connue sous ce nom) ou personne créée sur le
 * téléphone (`id = l-{clientId}`, `pending`) — D-HL-22 (JP 07/12).
 */
export interface SavedGuest {
  id: string;
  displayName: string;
  kind: AssemblyGuestKind;
  pending: boolean;
}

/**
 * Ajout / modification d'une personne sans l'application — lot JRN (JP 30/11, contrat
 * `30_11_2026/03_Contrat_Journal_Sans_App_Notes_Priere.md` §8.2).
 *
 * - D-JRN-01 : fiche PERSISTANTE de l'assemblée (nom + Frère / Invité), gardée même si le CR n'est
 *   pas enregistré (dit par `guests.addHint`).
 * - D-JRN-02 : droit = écrire un CR (`canWrite`) — le serveur reste juge ; 403 `HIERARCHIE_SUIVI`
 *   → `onLocked` (verrou Caleb, jamais un toast).
 * - D-JRN-03 : ouverte depuis le formulaire du CR et depuis l'écran de gestion.
 * - Q6 (choix par défaut) : type **Invité** à l'ajout.
 * - Erreurs 422 (`GUEST_NAME_INVALID`, `GUEST_ALREADY_EXISTS`, `GUEST_LIMIT_REACHED`) traduites
 *   sous `assemblyLife.errors.*`.
 *
 * D-HL-16 / D-HL-22 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.5) : avec `onSavedLocal` (écrans de la Vie
 * d'assemblée), AJOUTER = personne enregistrée sur le téléphone puis mise en file (`assembly.guest`), sans attendre le
 * serveur — elle revient aussitôt cochable
 * (`l-{clientId}`, « (en attente) »). Un nom déjà connu de l'assemblée (`knownGuests`, même nom normalisé —
 * RG-JRN-02) renvoie la fiche existante au lieu d'en créer une seconde ; un refus du serveur (`GUEST_LIMIT_REACHED`…)
 * apparaît ensuite sur l'écran de gestion (« Non envoyé »). RENOMMER / changer le type : EN LIGNE seulement (Q20,
 * RG-HL-47 : bouton grisé « Disponible avec du réseau »). Sans `onSavedLocal` (saisie de l'historique de l'Étude, lot
 * HIS — elle a besoin d'un id du serveur), l'ajout reste EN LIGNE et `onSaved` reçoit la fiche du serveur, comme avant.
 */
export default function AssemblyGuestEditor({
  visible,
  unitId,
  guest,
  knownGuests,
  onClose,
  onSaved,
  onSavedLocal,
  onLocked,
}: {
  visible: boolean;
  unitId: string;
  /** null = ajout ; sinon modification (nom, type). */
  guest: AssemblyGuest | null;
  /** Personnes déjà connues de l'assemblée (cache + téléphone), pour ne pas créer de doublon (ajout local). */
  knownGuests?: SavedGuest[];
  onClose: () => void;
  /** Fiche du serveur : modification, ou ajout EN LIGNE (sans `onSavedLocal`). */
  onSaved?: (g: AssemblyGuest) => void;
  /** D-HL-22 (JP 07/12) : ajout LOCAL d'abord (file), personne renvoyée aussitôt. */
  onSavedLocal?: (g: SavedGuest) => void;
  onLocked?: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* Corps remonté à chaque ouverture (clé) : la saisie repart du nom et du type de la fiche. */}
      {visible && (
        <EditorBody
          key={guest?.id ?? 'new'}
          unitId={unitId}
          guest={guest}
          knownGuests={knownGuests ?? []}
          onClose={onClose}
          onSaved={onSaved}
          onSavedLocal={onSavedLocal}
          onLocked={onLocked}
        />
      )}
    </Modal>
  );
}

function EditorBody({
  unitId,
  guest,
  knownGuests,
  onClose,
  onSaved,
  onSavedLocal,
  onLocked,
}: {
  unitId: string;
  guest: AssemblyGuest | null;
  knownGuests: SavedGuest[];
  onClose: () => void;
  onSaved?: (g: AssemblyGuest) => void;
  onSavedLocal?: (g: SavedGuest) => void;
  onLocked?: () => void;
}) {
  const { t } = useLanguage();
  const net = useNetworkStatus();
  const [name, setName] = useState(guest?.displayName ?? '');
  // Q6 (choix par défaut, contrat §14) : Invité.
  const [kind, setKind] = useState<AssemblyGuestKind>(guest?.kind ?? 'INVITE');
  const [saving, setSaving] = useState(false);
  // Q20 / RG-HL-47 (JP 07/12) : renommer (et l'ajout en ligne de l'historique) demande le réseau ; l'ajout local, jamais.
  const local = !guest && !!onSavedLocal;
  const renameOffline = !local && !net.online;

  const onSubmit = async () => {
    const displayName = name.trim();
    if (!displayName || renameOffline) return;
    setSaving(true);
    try {
      if (!local) {
        const saved = guest
          ? await updateAssemblyGuest(guest.id, { displayName, kind })
          : await createAssemblyGuest(unitId, { displayName, kind });
        onSaved?.(saved);
        return;
      }
      const norm = normalizeGuestName(displayName);
      const known = knownGuests.find((g) => normalizeGuestName(g.displayName) === norm);
      if (known) {
        onSavedLocal?.(known);
        return;
      }
      const created = await addLocalGuest({ unitId, displayName, kind });
      if (!created) {
        notify(t('common.appName'), t('errors.saveFailed'));
        return;
      }
      onSavedLocal?.({
        id: created.serverId ?? localRef(created.clientId),
        displayName: created.displayName,
        kind: created.kind,
        pending: !created.serverId,
      });
    } catch (e: any) {
      if (hierarchyAccessDenied(e)) {
        onClose();
        onLocked?.();
        return;
      }
      notify(t('common.appName'), assemblyErrorMessage(e, t, t('errors.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  return (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <Card style={styles.sheet}>
          <Text style={styles.title}>{guest ? t('assemblyLife.guests.editTitle') : t('assemblyLife.guests.add')}</Text>
          {!guest && <Text style={styles.hint}>{t('assemblyLife.guests.addHint')}</Text>}

          <Label style={{ marginTop: 16, marginBottom: 8 }}>{t('assemblyLife.guests.name')}</Label>
          <Field
            value={name}
            onChangeText={setName}
            maxLength={120}
            autoFocus
            autoCapitalize="words"
            returnKeyType="done"
            onSubmitEditing={onSubmit}
          />

          <Label style={{ marginTop: 16, marginBottom: 8 }}>{t('assemblyLife.guests.kind')}</Label>
          <View style={styles.chips}>
            {KINDS.map((k) => (
              <Chip
                key={k}
                label={t(`assemblyLife.guests.kind${k}`)}
                selected={kind === k}
                accent={k === 'INVITE'}
                onPress={() => setKind(k)}
              />
            ))}
          </View>

          {renameOffline && <Text style={styles.hint}>{t('offline.onlineOnly')}</Text>}

          <View style={styles.actions}>
            <Pressable onPress={onClose} hitSlop={8} style={styles.cancel}>
              <Text style={styles.cancelText}>{t('common.cancel')}</Text>
            </Pressable>
            <Button
              label={guest ? t('common.save') : t('assemblyLife.guests.addShort')}
              onPress={onSubmit}
              loading={saving}
              disabled={!name.trim() || renameOffline}
              height={46}
              style={{ flex: 1 }}
            />
          </View>
        </Card>
      </KeyboardAvoidingView>
  );
}

/** D-JRN-01 (JP 30/11) : pastille « Frère » (mousse) / « Invité » (terre) d'une personne sans l'application. */
export function GuestKindBadge({ kind }: { kind: AssemblyGuestKind }) {
  const { t } = useLanguage();
  const invited = kind === 'INVITE';
  return (
    <Text style={[styles.badge, invited ? styles.badgeInvited : styles.badgeBrother]}>
      {t(`assemblyLife.guests.kind${kind}`)}
    </Text>
  );
}

const styles = StyleSheet.create({
  badge: {
    fontFamily: fonts.sans,
    fontSize: 10.5,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 99,
    overflow: 'hidden',
  },
  badgeBrother: { color: colors.moss, backgroundColor: colors.mossTint2 },
  badgeInvited: { color: colors.earthDeep, backgroundColor: colors.earth + '2E' },
  backdrop: { flex: 1, backgroundColor: colors.mossDeep + 'B3', justifyContent: 'flex-end' },
  sheet: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 32,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  title: { fontFamily: fonts.serif, fontSize: 21, color: colors.ink },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 6, lineHeight: 18 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 22 },
  cancel: { paddingHorizontal: 6, paddingVertical: 10 },
  cancelText: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink3 },
});

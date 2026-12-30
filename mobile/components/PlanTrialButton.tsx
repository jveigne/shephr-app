import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Button from '@/components/Button';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { isChainManager } from '@/services/authApi';
import { getEntitlements, getPersonalEntitlements, PLAN_DIRIGEANT_HIERARCHIE } from '@/services/entitlementsApi';
import { activateCalebTrial, activateNehemieTrial, trialErrorCode, type TrialActivation } from '@/services/trialApi';
import { emitEntitlementsChanged } from '@/services/entitlementsEvents';
import { useOffersEnabled } from '@/services/offersSwitch';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { parseLocalDate } from '@/utils/format';
import { notify } from '@/utils/dialogs';

/**
 * Offre dont l'année offerte peut être activée depuis l'app.
 * - `caleb` : plan personnel `DIRIGEANT_HIERARCHIE`, axe CHAÎNE (D-ESS-01, JP 30/11) ;
 * - `nehemie` : plan de VILLE `EGLISE_VILLE`, axe GÉOGRAPHIQUE, une fois par ville (D-ESS-10 / 11, JP 30/11).
 * Josué (`national`, D-ESS-13) attend la fusion de `feat/conf-pays` (avenant 02 §0, P-ESS-B) : rien de
 * Josué n'est recréé ici — à ajouter alors (`activateJosueTrial`, `isNationalCoordinator`).
 */
export type TrialKind = 'caleb' | 'nehemie';

/** Refus 422 après lesquels les écrans se relisent (le droit est peut-être déjà ouvert) — contrat §9.1 n°6. */
const RELOAD_ON = new Set(['TRIAL_ALREADY_USED', 'SUBSCRIPTION_ALREADY_ACTIVE', 'SUBSCRIPTION_CHECKOUT_PENDING']);

/** Codes traduits sous `offers.trial.errors.*` (repli commun, lot ESS). */
const COMMON_ERRORS = new Set([
  'TRIAL_ALREADY_USED',
  'SUBSCRIPTION_ALREADY_ACTIVE',
  'SUBSCRIPTION_CHECKOUT_PENDING',
  'NOT_LEADER',
  'BILLING_OFFER_NOT_FOUND',
  'TOO_MANY_REQUESTS',
]);

/** Avenant 02 §10.2 — codes propres à une offre (`offers.trial.{kind}.errors.*`), prioritaires sur le repli. */
const KIND_ERRORS: Record<TrialKind, Set<string>> = {
  caleb: new Set(),
  nehemie: new Set([
    'TRIAL_ALREADY_USED',
    'SUBSCRIPTION_ALREADY_ACTIVE',
    'SUBSCRIPTION_CHECKOUT_PENDING',
    'NOT_LOCALITY_LEADER',
    'BILLING_LOCALITY_REQUIRED',
    'RESOURCE_NOT_FOUND',
  ]),
};

/** Préfixe i18n des libellés : Caleb garde les clés du lot ESS (`offers.trial.*`). */
const PREFIX: Record<TrialKind, string> = { caleb: 'offers.trial', nehemie: 'offers.trial.nehemie' };

/**
 * Bouton « Activer l'offre … pour 1 an » — lot « ESS » (JP 30/11), contrat
 * `cmfipraise-backend/docs/shephr/30_11_2026/01_Contrat_Essai_Caleb.md` §9.1, généralisé par l'avenant
 * `02_Avenant_Essai_Nehemie_Josue.md` §7 (D-ESS-16, JP 30/11) : une seule logique (lecture de la
 * disponibilité, double appui ignoré, succès, erreurs, relecture) pour toutes les offres.
 *
 * <p>D-ESS-04 / D-ESS-16 (JP 30/11) : SEULE exception mobile à « aucun bouton d'offre » (D-ABO-13 /
 * D-OFF-09) — AUCUN prix, montant, période, mention de paiement, carte ni code ici ; ne pas en ajouter.
 *
 * <p>Disponibilité lue sur le SERVEUR seul (RG-ESS-06 / RG-ESS-19 : le front ne recalcule rien), au
 * focus et sur `onEntitlementsChanged` :
 * - Caleb : `GET /entitlements/personal` › plan `DIRIGEANT_HIERARCHIE` › `trialAvailable` ;
 * - Néhémie : `GET /entitlements?nodeId={ville}` › `trialAvailable` (+ `localityName` pour le libellé).
 * Pré-filtre sans appel réseau : Caleb = `isChainManager(me)` ; Néhémie = session, compte non
 * superAdmin, ville connue. Ne rend rien tant que la réponse n'est pas lue, en cas d'erreur ou si
 * `trialAvailable = false` : le verrou garde alors son seul lien « En savoir plus » (D-ESS-05 / 15).
 *
 * <p>Succès : message avec la date de fin (incluse), puis `emitEntitlementsChanged()` (les écrans
 * abonnés se relisent — déverrouillage sans relancer l'app) et `refreshMe()`.
 * Changer de ville : remonter le composant (`key`), comme le fait `FeatureLock`.
 */
export default function PlanTrialButton({
  kind,
  localityId,
  variant = 'primary',
}: {
  kind: TrialKind;
  /** Néhémie : la ville verrouillée (obligatoire, sinon rien n'est rendu). */
  localityId?: string | null;
  /** Prévu pour l'ordre Josué puis Néhémie d'un coordinateur (avenant 02 §8.1, [J]). */
  variant?: 'primary' | 'secondary';
}) {
  const { t } = useLanguage();
  const { token, me, refreshMe } = useAuth();
  const offers = useOffersEnabled(); // JP 29/12 : offres coupées, aucun essai proposé
  const eligible =
    offers && (kind === 'caleb' ? !!token && isChainManager(me) : !!token && !!me && !me.superAdmin && !!localityId);
  const [available, setAvailable] = useState(false);
  const [cityName, setCityName] = useState<string | null>(null);
  // Ville résolue par le serveur (`EntitlementsResponse.localityId`) : celle qui est activée, même si
  // l'appelant a passé un nœud rattaché à la ville.
  const [cityId, setCityId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Un second appui pendant l'appel est ignoré (comme `FeatureLock.openOffers`).
  const pending = useRef(false);

  const load = useCallback(async () => {
    // Non éligible : rien à lire (le rendu teste déjà `eligible`).
    if (!eligible) return;
    try {
      if (kind === 'caleb') {
        const personal = await getPersonalEntitlements();
        const plan = personal.plans.find((p) => p.planCode === PLAN_DIRIGEANT_HIERARCHIE);
        setAvailable(!!plan?.trialAvailable);
      } else if (localityId) {
        const ent = await getEntitlements(localityId);
        setCityName(ent.localityName);
        setCityId(ent.localityId);
        setAvailable(ent.trialAvailable && !!ent.localityId);
      }
    } catch {
      // Panne : pas de bouton, le verrou actuel reste (D-ESS-05 / 15).
      setAvailable(false);
    }
  }, [eligible, kind, localityId]);

  // Relu au focus (montage compris), comme `useCalebAssemblyGate`.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useEntitlementsChanged(() => {
    void load();
  });

  /** Date longue dans la langue de l'app, sans décalage de fuseau (`YYYY-MM-DD` lu en date locale). */
  const longDate = (iso: string) => {
    const d = parseLocalDate(iso);
    const month = t('common.monthsLong').split(',')[d.getMonth()] ?? '';
    return `${d.getDate()} ${month} ${d.getFullYear()}`;
  };

  const errorText = (code: string | null) =>
    code && KIND_ERRORS[kind].has(code)
      ? t(`${PREFIX[kind]}.errors.${code}`)
      : t(`offers.trial.errors.${code && COMMON_ERRORS.has(code) ? code : 'generic'}`);

  const onActivate = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      let activation: TrialActivation;
      if (kind === 'caleb') {
        activation = await activateCalebTrial();
      } else {
        activation = await activateNehemieTrial((cityId ?? localityId) as string);
      }
      const date = longDate(activation.endDate);
      const city = activation.localityName ?? cityName ?? '';
      notify(t(`${PREFIX[kind]}.activatedTitle`), t(`${PREFIX[kind]}.activated`, { date, city }));
      setAvailable(false);
      emitEntitlementsChanged();
      void refreshMe();
    } catch (e) {
      const code = trialErrorCode(e);
      setError(errorText(code));
      if (code && RELOAD_ON.has(code)) emitEntitlementsChanged();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  if (!eligible) return null;
  // Revue ESS (30/11) : après un 422 (essai déjà utilisé, droit déjà ouvert, caisse en cours) la relecture
  // passe `available` à faux — le message reste affiché seul, sinon l'appui ferait disparaître le bouton
  // sans explication.
  if (!available) {
    return error ? (
      <View style={styles.root}>
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      </View>
    ) : null;
  }
  const primary = variant === 'primary';
  const label = busy ? t('offers.trial.activating') : t(`${PREFIX[kind]}.button`, { city: cityName ?? '' });
  return (
    <View style={styles.root}>
      {/* Libellé passé en enfant (et non `label`) : celui de Néhémie porte la ville et peut tenir sur deux
          lignes (avenant 02 §10.2) — hauteur minimale au lieu d'une hauteur fixe. */}
      <Button
        variant={primary ? 'primary' : 'ghost'}
        fullWidth
        disabled={busy}
        style={styles.button}
        iconLeft={busy ? <ActivityIndicator color={primary ? colors.white : colors.moss} size="small" /> : undefined}
        onPress={() => void onActivate()}
      >
        <Text style={[styles.label, { color: primary ? colors.white : colors.moss }]}>{label}</Text>
      </Button>
      <Text style={styles.hint}>{t(`${PREFIX[kind]}.hint`)}</Text>
      {!!error && (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignSelf: 'stretch', alignItems: 'center', gap: 6, marginTop: 4 },
  button: { height: 'auto', minHeight: 48, paddingVertical: 10 },
  label: { fontFamily: fonts.sans, fontSize: 16, fontWeight: '600', letterSpacing: -0.1, flexShrink: 1, textAlign: 'center' },
  hint: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, textAlign: 'center', lineHeight: 17 },
  error: { fontFamily: fonts.sans, fontSize: 13, color: colors.clay, textAlign: 'center', lineHeight: 18 },
});

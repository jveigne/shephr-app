import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Platform,
  Share,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as WebBrowser from 'expo-web-browser';
import Button from '@/components/Button';
import Card from '@/components/Card';
import PdfReader, { isPdfReaderAvailable, type PdfSource } from '@/components/documents/PdfReader';
import { colors, fonts, radii } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { isAttachedAccount } from '@/services/authApi';
import {
  categoryLabel,
  documentErrorCode,
  downloadOpenDocumentPdfWeb,
  getDocumentFile,
  getDocumentPreview,
  getPublicDocument,
  isDocumentDownloadable,
  isDocumentGone,
  logDocumentEvent,
  shareDocumentPdf,
  type PublicDocument,
} from '@/services/documentsApi';
import {
  forgetFullCache,
  fullCacheFileName,
  getReadDocument,
  markFullyCached,
  rememberDocument,
  clearOpenReaderSlug,
  setOpenReaderSlug,
} from '@/services/documentReadCache';
import { clearReturnTarget, rememberReturnTarget } from '@/services/returnTarget';
import { getNetworkSnapshot } from '@/services/offline/network';
import { webReaderUrl } from '@/constants/links';
import { goBack } from '@/utils/navigation';
import { notify } from '@/utils/dialogs';

/**
 * Plan 18/10 (§6.3, lot D5) — LECTEUR d'un document partagé par lien universel
 * `https://<SHARE_DOMAIN>/d/{slug}[?r={ref}]` : expo-router fait correspondre ce chemin (Universal
 * Link iOS / App Link Android, `app.json`) ; on y vient aussi de l'espace Documents.
 *
 * <p>Qui lit quoi (RG-DOC-01, D-DOC-04 JP 18/10) :
 * - compte connecté ET rattaché (`isAttachedAccount`, tout ministère — D-DOC-12) → document
 *   COMPLET (`/api/church/documents/{slug}/file`), mis en cache disque sous `${slug}-v${version}`
 *   et relisible hors ligne (D-DOC-13, RG-DOC-08) ;
 * - non connecté → aperçu (`/preview`) + mur « Se connecter / Créer un compte » ;
 * - connecté non rattaché (ou 403 `DOCUMENT_JOIN_REQUIRED` : le serveur reste juge) → aperçu + mur
 *   « Rejoindre mon assemblée » (`/(auth)/join`) ;
 * - document `open` (D-DOC-06) → complet pour tous, sans mur.
 * 404 et 410 → « Ce document n'est plus disponible » (RG-DOC-02 : jamais de lien mort).
 *
 * <p>Retour après connexion : la cible (`/d/{slug}?r=…`) est mémorisée dès qu'on arrive sans
 * session, et à chaque bouton du mur ; connexion, inscription et `/join` la rouvrent
 * (`services/returnTarget`, `utils/authRouting`). L'écran resté sous la pile se recharge alors avec
 * la nouvelle session.
 *
 * <p>Journal (RG-DOC-10, contrat §4.4) : `OPEN` une fois par ouverture, `WALL` une fois quand le mur
 * s'affiche, `SHARE` avant la feuille de partage — tous en `surface = APP`, avec le `?r=` reçu.
 *
 * <p>D-DOC-17 (JP 26/10) — « Enregistrer / Envoyer le PDF » : seulement quand le document COMPLET est
 * affiché (rattaché ou `open`) et `downloadable` (D-DOC-16) ; le fichier du cache, nommé d'après le
 * titre, part à la feuille de partage du système ; `DOWNLOAD` est journalisé ensuite (D-DOC-18).
 * Jamais sur un aperçu.
 *
 * <p>Expo web (démos, D-DOC-13) : pas de lecteur natif → la page web du lecteur en `iframe` (+ lien de
 * téléchargement d'un document `open`, D-DOC-17).
 */
export default function DocumentLinkScreen() {
  const params = useLocalSearchParams<{ slug?: string | string[]; r?: string | string[] }>();
  const slug = first(params.slug) ?? '';
  const ref = first(params.r) || null;
  if (Platform.OS === 'web') return <DocumentWebFrame slug={slug} refParam={ref} />;
  return <DocumentReader slug={slug} refParam={ref} />;
}

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Chemin à rouvrir après connexion — le `?r=` suit, pour relier l'ouverture au partage (D-DOC-11). */
function linkPath(slug: string, ref: string | null): string {
  return ref ? `/d/${slug}?r=${ref}` : `/d/${slug}`;
}

type WallKind = 'login' | 'join';

type Phase =
  | { kind: 'loading' }
  | { kind: 'gone' }
  /**
   * `detail` : cause technique (statut HTTP + code, ou message du lecteur natif), affichée en petit. `evicted` :
   * D-HL-33 (JP 08/12) — hors ligne, le PDF complet a été retiré par le budget de stockage (message propre).
   */
  | { kind: 'error'; offline: boolean; detail?: string; evicted?: boolean }
  | {
      kind: 'ready';
      /** `full` : document complet (rattaché ou `open`) ; `preview` : aperçu seul. */
      mode: 'full' | 'preview';
      source: PdfSource;
      /** Relu depuis le cache disque sans URL : un échec doit redemander `/file`. */
      fromCacheOnly: boolean;
      /** Version du PDF complet chargé (à marquer « en cache » une fois affiché). */
      fullVersion: number | null;
      /** Mur à afficher en fin d'aperçu ; null = aucun (RG-DOC-01c). */
      wall: WallKind | null;
    };

/**
 * Cause technique d'un échec, pour le support (une tablette de test sans journal le 20/10) : statut
 * HTTP + code métier, sinon message d'erreur — sans la requête d'une URL signée (`DownloadFailed:<url>`).
 */
function errorDetail(e: any): string {
  const status = e?.response?.status;
  if (status) return `HTTP ${status}${documentErrorCode(e) ? ` ${documentErrorCode(e)}` : ''}`;
  const status2 = typeof e?.status === 'number' ? ` (HTTP ${e.status})` : '';
  const msg = String(e?.message ?? e?.nativeEvent?.message ?? e ?? 'unknown').replace(/\?\S*/g, '');
  return `${msg.slice(0, 160)}${status2}`;
}

/**
 * D-HL-33 (JP 08/12) — garde anti-chargement sans fin : un PDF téléchargé depuis le réseau dont le chargement ne
 * progresse plus depuis 30 s, réseau absent, se termine par le message « hors ligne » (en ligne : aucune limite).
 */
const PDF_STALL_MS = 30_000;

function DocumentReader({ slug, refParam }: { slug: string; refParam: string | null }) {
  const insets = useSafeAreaInsets();
  const { t, language } = useLanguage();
  const { ready, isAuthenticated, me, hasDocuments } = useAuth();
  const attached = isAuthenticated && isAttachedAccount(me);
  // D-HL-27 (JP 07/12, lot OFF-5) : mémoire de lecture rangée PAR COMPTE (`documents.read`) ; sans session, rien n'est
  // mémorisé (un visiteur ne lit jamais le PDF complet).
  const ownerId = isAuthenticated ? (me?.id ?? null) : null;

  const [doc, setDoc] = useState<PublicDocument | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState<number | null>(null);
  const [wallOpen, setWallOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // Journal : une fois par OUVERTURE de l'écran (et par slug), pas à chaque rechargement dû à un
  // changement de session.
  const openLogged = useRef<string | null>(null);
  const wallLogged = useRef<string | null>(null);
  // Le chargement le plus récent seul a le droit d'écrire l'état.
  const loadSeq = useRef(0);

  // D-HL-33 (JP 08/12) : le document ouvert n'est jamais évincé par le budget ni purgé comme orphelin.
  // Étape G : posé au premier plan, retiré seulement s'il porte encore CE slug (deux lecteurs empilés : fermer le
  // second ne laisse pas le premier sans protection, il la reprend en revenant au premier plan).
  useFocusEffect(
    useCallback(() => {
      if (!slug) return undefined;
      setOpenReaderSlug(slug);
      return () => clearOpenReaderSlug(slug);
    }, [slug]),
  );

  // Arrivée sans session : on retient le lien pour y revenir après connexion / inscription.
  useEffect(() => {
    if (ready && !isAuthenticated && slug) void rememberReturnTarget(linkPath(slug, refParam));
  }, [ready, isAuthenticated, slug, refParam]);

  // …et on l'oublie si la personne quitte le lecteur SANS s'être connectée : sinon une connexion
  // ultérieure (dans le TTL) la ramènerait sur un document abandonné. Aller vers login / signup / join
  // empile un écran sans démonter le lecteur ; après connexion, la session est déjà ouverte au
  // démontage et `takeReturnTarget` a lui-même vidé la cible.
  const authRef = useRef(isAuthenticated);
  useEffect(() => {
    authRef.current = isAuthenticated;
  }, [isAuthenticated]);
  useEffect(
    () => () => {
      if (!authRef.current) void clearReturnTarget();
    },
    [],
  );

  /** Aperçu (ou document complet si `open`) via l'URL signée publique. */
  const previewPhase = useCallback(
    async (d: PublicDocument, wall: WallKind | null): Promise<Phase> => {
      const p = await getDocumentPreview(d.slug);
      const hasWall = !d.open && d.freePages < d.pageCount;
      return {
        kind: 'ready',
        mode: d.open ? 'full' : 'preview',
        // Pas de cache disque pour l'aperçu : changer `freePages` le réécrit SOUS LA MÊME version
        // (contrat §3.5) — un fichier gardé par version serait périmé.
        source: { uri: p.url, cache: false },
        fromCacheOnly: false,
        fullVersion: null,
        wall: hasWall ? wall : null,
      };
    },
    [],
  );

  /** Document complet d'un compte rattaché : cache disque d'abord, `/file` sinon. */
  const fullPhase = useCallback(
    async (d: PublicDocument, skipCache: boolean): Promise<Phase> => {
      const entry = skipCache ? null : await getReadDocument(ownerId, d.slug);
      if (entry?.fullVersion === d.version && isPdfReaderAvailable()) {
        // Contrat §5.1 : version en cache = version serveur → relue sans rappeler `/file`.
        return {
          kind: 'ready',
          mode: 'full',
          source: { uri: '', cache: true, cacheFileName: fullCacheFileName(d.slug, d.version) },
          fromCacheOnly: true,
          fullVersion: d.version,
          wall: null,
        };
      }
      const f = await getDocumentFile(d.slug);
      return {
        kind: 'ready',
        mode: 'full',
        source: { uri: f.url, cache: true, cacheFileName: fullCacheFileName(d.slug, f.version) },
        fromCacheOnly: false,
        fullVersion: f.version,
        wall: null,
      };
    },
    [ownerId],
  );

  const load = useCallback(
    async (opts?: { skipCache?: boolean }) => {
      if (!ready || !slug) return;
      const seq = ++loadSeq.current;
      const apply = (p: Phase) => {
        if (seq === loadSeq.current) setPhase(p);
      };
      setPhase({ kind: 'loading' });
      setWallOpen(false);
      setPage(1);
      setPages(null);

      /** Hors ligne : un document déjà lu EN ENTIER sur cet appareil se relit (D-DOC-13). */
      const fromDevice = async (): Promise<Phase | null> => {
        const entry = await getReadDocument(ownerId, slug);
        if (entry && attached && entry.fullVersion === entry.doc.version && isPdfReaderAvailable()) {
          setDoc(entry.doc);
          return {
            kind: 'ready',
            mode: 'full',
            source: { uri: '', cache: true, cacheFileName: fullCacheFileName(slug, entry.doc.version) },
            fromCacheOnly: true,
            fullVersion: entry.doc.version,
            wall: null,
          };
        }
        return null;
      };

      // D-HL-27 / RG-HL-40 (JP 07/12, lot OFF-5) : réseau absent ou dégradé (RG-HL-35) → pas d'attente du délai de la
      // fiche, le PDF complet gardé s'ouvre tout de suite (sinon on tente quand même le réseau).
      if (!opts?.skipCache && !getNetworkSnapshot().online) {
        const local = await fromDevice();
        if (seq !== loadSeq.current) return;
        if (local) return apply(local);
      }

      let d: PublicDocument;
      try {
        d = await getPublicDocument(slug);
      } catch (e: any) {
        if (seq !== loadSeq.current) return;
        if (isDocumentGone(e)) return apply({ kind: 'gone' });
        if (!e?.response) {
          const local = await fromDevice();
          if (local) return apply(local);
          const entry = await getReadDocument(ownerId, slug);
          if (entry) setDoc(entry.doc);
          // D-HL-33 (JP 08/12) : retiré du téléphone par le budget de stockage → message dédié.
          return apply({
            kind: 'error',
            offline: true,
            evicted: !!entry && entry.fullVersion == null && entry.evictedForSpace === true,
          });
        }
        console.warn('[documents] fiche', errorDetail(e));
        return apply({ kind: 'error', offline: false, detail: errorDetail(e) });
      }
      if (seq !== loadSeq.current) return;
      setDoc(d);
      void rememberDocument(ownerId, d);
      if (openLogged.current !== slug) {
        openLogged.current = slug;
        void logDocumentEvent(slug, 'OPEN', refParam);
      }

      try {
        if (d.open) return apply(await previewPhase(d, null));
        if (attached) {
          try {
            return apply(await fullPhase(d, !!opts?.skipCache));
          } catch (e: any) {
            // Le serveur reste juge du rattachement (contrat §2.3).
            if (documentErrorCode(e) !== 'DOCUMENT_JOIN_REQUIRED') throw e;
            return apply(await previewPhase(d, 'join'));
          }
        }
        return apply(await previewPhase(d, isAuthenticated ? 'join' : 'login'));
      } catch (e: any) {
        if (isDocumentGone(e)) return apply({ kind: 'gone' });
        console.warn('[documents] fichier', errorDetail(e));
        return apply({ kind: 'error', offline: !e?.response, detail: errorDetail(e) });
      }
    },
    [ready, slug, attached, isAuthenticated, ownerId, refParam, previewPhase, fullPhase],
  );

  // Rechargé quand la session change : retour de la connexion ou du rattachement sur cet écran.
  useEffect(() => {
    void load();
  }, [load]);

  // D-HL-33 (JP 08/12) — garde anti-chargement sans fin (PDF_STALL_MS) : réarmée à chaque progression, levée à la fin
  // du chargement ; ne conclut « hors ligne » que si le réseau manque vraiment, sinon elle se réarme.
  const stallTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stallSeq = useRef<number | null>(null);
  const clearStall = useCallback(() => {
    if (stallTimer.current) clearTimeout(stallTimer.current);
    stallTimer.current = null;
  }, []);
  const armStall = useCallback(() => {
    clearStall();
    const seq = loadSeq.current;
    const tick = () => {
      if (seq !== loadSeq.current || stallSeq.current !== seq) return;
      if (getNetworkSnapshot().online === false) {
        stallTimer.current = null;
        setPhase((p) => (p.kind === 'ready' && seq === loadSeq.current ? { kind: 'error', offline: true } : p));
        return;
      }
      stallTimer.current = setTimeout(tick, PDF_STALL_MS);
    };
    stallTimer.current = setTimeout(tick, PDF_STALL_MS);
  }, [clearStall]);
  const downloading_ = phase.kind === 'ready' && !phase.fromCacheOnly && !!phase.source.uri;
  useEffect(() => {
    if (!downloading_) {
      stallSeq.current = null;
      clearStall();
      return;
    }
    stallSeq.current = loadSeq.current;
    armStall();
    return clearStall;
  }, [downloading_, phase, armStall, clearStall]);
  const onLoadProgress = () => {
    if (stallSeq.current === loadSeq.current && stallTimer.current) armStall();
  };

  const onLoadComplete = (n: number) => {
    stallSeq.current = null;
    clearStall();
    setPages(n);
    if (phase.kind === 'ready' && phase.mode === 'full' && phase.fullVersion != null && !doc?.open) {
      void markFullyCached(ownerId, slug, phase.fullVersion);
    }
    if (n <= 1) reachEnd();
  };

  const onPageChanged = (p: number, n: number) => {
    setPage(p);
    setPages(n);
    if (p >= n) reachEnd();
  };

  /** Dernière page de l'aperçu atteinte : le mur s'ouvre (journal `WALL`, une fois). */
  const reachEnd = () => {
    if (phase.kind !== 'ready' || !phase.wall) return;
    setWallOpen(true);
    if (wallLogged.current !== slug) {
      wallLogged.current = slug;
      void logDocumentEvent(slug, 'WALL', refParam);
    }
  };

  const onPdfError = (e: unknown) => {
    console.warn('[documents] lecteur PDF', errorDetail(e));
    // Cache disque purgé par le système : on ne le promet plus et on redemande le fichier.
    if (phase.kind === 'ready' && phase.fromCacheOnly) {
      void forgetFullCache(ownerId, slug).then(() => load({ skipCache: true }));
      return;
    }
    // D-HL-33 (JP 08/12) : téléchargement interrompu faute de réseau → message « hors ligne », pas « échec ».
    setPhase({ kind: 'error', offline: getNetworkSnapshot().online === false, detail: errorDetail(e) });
  };

  /** RG-SHARE-01/03 : journal `SHARE` d'abord (→ lien `?r=`), repli sur le lien sans `r`. */
  const onShare = async () => {
    if (!doc || sharing) return;
    setSharing(true);
    try {
      const res = await logDocumentEvent(slug, 'SHARE', refParam);
      const url = res?.shareUrl ?? doc.shareUrl;
      await Share.share(
        Platform.OS === 'ios'
          ? { message: doc.title, url }
          : { message: `${doc.title}\n${url}`, title: doc.title },
        { dialogTitle: t('documents.reader.share') },
      );
    } catch {
      // Feuille fermée ou indisponible : rien à signaler.
    } finally {
      setSharing(false);
    }
  };

  /**
   * D-DOC-17 (JP 26/10) — PDF complet → feuille de partage ; `DOWNLOAD` (D-DOC-18) une fois la
   * feuille refermée sans erreur (le système ne dit pas si l'on a réellement envoyé).
   */
  const onDownload = async () => {
    if (!doc || downloading || phase.kind !== 'ready' || phase.mode !== 'full') return;
    setDownloading(true);
    try {
      const res = await shareDocumentPdf(
        doc,
        phase.source.cacheFileName ?? null,
        t('documents.reader.download'),
      );
      if (res === 'unavailable') {
        notify(t('documents.reader.download'), t('documents.reader.downloadUnavailable'));
        return;
      }
      void logDocumentEvent(slug, 'DOWNLOAD', refParam);
    } catch (e) {
      console.warn('[documents] téléchargement', errorDetail(e));
      notify(t('documents.reader.download'), t('documents.reader.downloadFailed'));
    } finally {
      setDownloading(false);
    }
  };

  const goToAuth = (target: '/(auth)/login' | '/(auth)/signup' | '/(auth)/join') => {
    void rememberReturnTarget(linkPath(slug, refParam)).then(() => router.push(target));
  };

  const showMore = hasDocuments && attached;
  const back = () => goBack(isAuthenticated ? '/(tabs)/home' : '/(auth)/login');

  // ─── Rendu ─────────────────────────────────────────────────────────────────────────────────

  if (phase.kind === 'gone') {
    return (
      <View style={[styles.root, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 24 }]}>
        <HeaderBack onPress={back} />
        <View style={styles.centered}>
          <Card variant="paper2" style={styles.stateCard}>
            <Ionicons name="document-outline" size={30} color={colors.ink3} />
            <Text style={styles.stateTitle}>{t('documents.reader.unavailableTitle')}</Text>
            <Text style={styles.stateBody}>{t('documents.reader.unavailableBody')}</Text>
            {showMore ? (
              <Button
                label={t('documents.reader.more')}
                onPress={() => router.replace('/documents')}
                fullWidth
                style={{ marginTop: 6 }}
              />
            ) : (
              <Button
                label={isAuthenticated ? t('documents.reader.home') : t('documents.wall.login')}
                variant="soft"
                onPress={() => router.replace(isAuthenticated ? '/(tabs)/home' : '/(auth)/login')}
                fullWidth
                style={{ marginTop: 6 }}
              />
            )}
          </Card>
        </View>
      </View>
    );
  }

  const ready_ = phase.kind === 'ready';
  const preview = ready_ && phase.mode === 'preview';
  const remaining = doc ? Math.max(0, doc.pageCount - doc.freePages) : 0;
  const category = doc ? categoryLabel(doc.categoryName, doc.categoryNameEn, language) : null;
  const subtitle = [doc?.author, category].filter(Boolean).join(' · ');
  const indicator = !ready_
    ? null
    : preview
      ? t('documents.reader.previewIndicator', { page, count: pages ?? doc?.freePages ?? 0 })
      : pages
        ? t('documents.reader.pageIndicator', { page, count: pages })
        : null;
  const nativeMissing = ready_ && !isPdfReaderAvailable();
  // D-DOC-17 : document complet effectivement affiché (lecteur natif présent), jamais l'aperçu.
  const canDownload = ready_ && phase.mode === 'full' && !nativeMissing && isDocumentDownloadable(doc);

  return (
    <View style={styles.root}>
      {/* En-tête léger : retour, titre, auteur · catégorie, indicateur de page. */}
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={back} hitSlop={10} style={styles.headerIcon} accessibilityLabel={t('common.back')}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>
            {doc?.title ?? t('documents.reader.loading')}
          </Text>
          {!!subtitle && (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          )}
        </View>
        {!!doc && (
          <Pressable
            onPress={onShare}
            hitSlop={10}
            style={styles.headerIcon}
            accessibilityLabel={t('documents.reader.share')}
          >
            {sharing ? (
              <ActivityIndicator size="small" color={colors.moss} />
            ) : (
              <Ionicons name="share-outline" size={21} color={colors.moss} />
            )}
          </Pressable>
        )}
      </View>
      {!!indicator && (
        <View style={styles.indicatorRow}>
          <Text style={[styles.indicator, preview && styles.indicatorPreview]}>{indicator}</Text>
        </View>
      )}

      {/* Corps */}
      <View style={{ flex: 1 }}>
        {phase.kind === 'loading' && (
          <View style={styles.centered}>
            <ActivityIndicator color={colors.moss} />
          </View>
        )}
        {phase.kind === 'error' && (
          <View style={styles.centered}>
            <Card variant="paper2" style={styles.stateCard}>
              <Ionicons
                name={phase.offline ? 'cloud-offline-outline' : 'alert-circle-outline'}
                size={28}
                color={colors.ink3}
              />
              <Text style={styles.stateBody}>
                {phase.offline
                  ? phase.evicted
                    ? t('offline.storage.pdfEvicted')
                    : t('documents.reader.offline')
                  : t('documents.reader.loadFailed')}
              </Text>
              {!!phase.detail && <Text style={styles.stateDetail}>{phase.detail}</Text>}
              <Button
                label={t('common.retry')}
                variant="soft"
                onPress={() => void load()}
                fullWidth
                style={{ marginTop: 6 }}
              />
            </Card>
          </View>
        )}
        {phase.kind === 'ready' &&
          (nativeMissing ? (
            // Binaire sans le module natif (dev build / version du store antérieure) : on le dit,
            // et le PDF reste ouvrable dans le navigateur du système.
            <View style={styles.centered}>
              <Card variant="paper2" style={styles.stateCard}>
                <Ionicons name="download-outline" size={28} color={colors.ink3} />
                <Text style={styles.stateTitle}>{t('documents.reader.updateTitle')}</Text>
                <Text style={styles.stateBody}>{t('documents.reader.updateBody')}</Text>
                {!!phase.source.uri && (
                  <Button
                    label={t('documents.reader.openInBrowser')}
                    variant="soft"
                    onPress={() => void WebBrowser.openBrowserAsync(phase.source.uri)}
                    fullWidth
                    style={{ marginTop: 6 }}
                  />
                )}
              </Card>
            </View>
          ) : (
            <PdfReader
              source={phase.source}
              onLoadComplete={onLoadComplete}
              onLoadProgress={onLoadProgress}
              onPageChanged={onPageChanged}
              onError={onPdfError}
            />
          ))}

        {/* Mur de fin d'aperçu (RG-DOC-01) — ton positif, jamais punitif (spec §7). */}
        {phase.kind === 'ready' && phase.wall && doc && (
          wallOpen ? (
            <View style={[styles.wallWrap, { paddingBottom: insets.bottom + 12 }]}>
              <Card style={styles.wall}>
                <Pressable
                  onPress={() => setWallOpen(false)}
                  hitSlop={10}
                  style={styles.wallClose}
                  accessibilityLabel={t('common.cancel')}
                >
                  <Ionicons name="close" size={18} color={colors.ink3} />
                </Pressable>
                <Text style={styles.wallTitle}>{t('documents.wall.title', { title: doc.title })}</Text>
                <Text style={styles.wallBody}>{t('documents.wall.body')}</Text>
                {remaining > 0 && (
                  <Text style={styles.wallRemaining}>
                    {t('documents.wall.remaining', { count: remaining })}
                  </Text>
                )}
                {phase.wall === 'login' ? (
                  <>
                    <Text style={styles.wallHint}>{t('documents.wall.loginHint')}</Text>
                    <Button
                      label={t('documents.wall.login')}
                      onPress={() => goToAuth('/(auth)/login')}
                      fullWidth
                      height={50}
                      style={{ marginTop: 12 }}
                      iconRight={<Ionicons name="arrow-forward" size={18} color={colors.white} />}
                    />
                    <Button
                      label={t('documents.wall.signup')}
                      variant="soft"
                      onPress={() => goToAuth('/(auth)/signup')}
                      fullWidth
                      height={46}
                      style={{ marginTop: 8 }}
                    />
                  </>
                ) : (
                  <>
                    <Text style={styles.wallHint}>{t('documents.wall.joinHint')}</Text>
                    <Button
                      label={t('documents.wall.join')}
                      onPress={() => goToAuth('/(auth)/join')}
                      fullWidth
                      height={50}
                      style={{ marginTop: 12 }}
                      iconRight={<Ionicons name="arrow-forward" size={18} color={colors.white} />}
                    />
                  </>
                )}
              </Card>
            </View>
          ) : (
            <View style={[styles.wallPillWrap, { bottom: showMore ? 16 : insets.bottom + 16 }]}>
              <Pressable onPress={() => setWallOpen(true)} style={styles.wallPill}>
                <Ionicons name="lock-open-outline" size={15} color={colors.white} />
                <Text style={styles.wallPillText}>
                  {remaining > 0
                    ? t('documents.wall.remaining', { count: remaining })
                    : t('documents.wall.continue')}
                </Text>
              </Pressable>
            </View>
          )
        )}
      </View>

      {/* Barre du bas : « Enregistrer / Envoyer le PDF » (D-DOC-17) et « D'autres documents » —
          l'espace Documents, si le compte y a accès. */}
      {(showMore || canDownload) && !wallOpen && (
        <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 10 }]}>
          {canDownload && (
            <Button
              label={t('documents.reader.download')}
              variant="soft"
              onPress={() => void onDownload()}
              loading={downloading}
              fullWidth
              height={46}
              iconLeft={<Ionicons name="download-outline" size={17} color={colors.mossDeep} />}
            />
          )}
          {showMore && (
            <Button
              label={t('documents.reader.more')}
              variant="soft"
              onPress={() => router.push('/documents')}
              fullWidth
              height={46}
              style={canDownload ? { marginTop: 8 } : undefined}
              iconLeft={<Ionicons name="library-outline" size={17} color={colors.mossDeep} />}
            />
          )}
        </View>
      )}
    </View>
  );
}

function HeaderBack({ onPress }: { onPress: () => void }) {
  const { t } = useLanguage();
  return (
    <View style={{ paddingHorizontal: 20 }}>
      <Pressable onPress={onPress} hitSlop={10} accessibilityLabel={t('common.back')}>
        <Ionicons name="chevron-back" size={22} color={colors.ink2} />
      </Pressable>
    </View>
  );
}

/**
 * D-DOC-13 — Expo web (démos) : `react-native-pdf` n'existe pas ; on affiche la page web du lecteur
 * (`shephr-app/web`, `/d/:slug`) en `iframe`. Elle journalise elle-même en `WEB` : rien ici.
 *
 * <p>D-DOC-17 (JP 26/10) — lien de téléchargement du fichier complet si la lecture complète y est
 * déjà permise : la page web n'affiche que l'aperçu (D-DOC-05), sauf un document `open` (D-DOC-06).
 * Donc lien pour `open` + téléchargeable seulement, sinon rien. Pas de `DOWNLOAD` : Expo web ne
 * journalise pas (`appPlatform()` nul, contrat §2.1).
 */
function DocumentWebFrame({ slug, refParam }: { slug: string; refParam: string | null }) {
  const { isAuthenticated } = useAuth();
  const { t } = useLanguage();
  const [doc, setDoc] = useState<PublicDocument | null>(null);
  const [downloading, setDownloading] = useState(false);
  useEffect(() => {
    let alive = true;
    if (slug) {
      getPublicDocument(slug)
        .then((d) => alive && setDoc(d))
        .catch(() => undefined); // la page web affiche elle-même l'erreur
    }
    return () => {
      alive = false;
    };
  }, [slug]);
  // La fiche d'un autre slug (navigation dans le même écran) ne compte pas.
  const canDownload = doc?.slug === slug && doc.open && isDocumentDownloadable(doc);
  const onDownload = async () => {
    if (!doc || downloading) return;
    setDownloading(true);
    try {
      await downloadOpenDocumentPdfWeb(doc);
    } catch {
      notify(t('documents.reader.download'), t('documents.reader.downloadFailed'));
    } finally {
      setDownloading(false);
    }
  };
  const src = webReaderUrl(slug) + (refParam ? `?r=${encodeURIComponent(refParam)}` : '');
  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: 12 }]}>
        <View style={{ flex: 1 }}>
          <HeaderBack onPress={() => goBack(isAuthenticated ? '/(tabs)/home' : '/(auth)/login')} />
        </View>
        {canDownload && (
          <Pressable
            onPress={() => void onDownload()}
            hitSlop={10}
            style={styles.webDownload}
            accessibilityRole="link"
            accessibilityLabel={t('documents.reader.download')}
          >
            {downloading ? (
              <ActivityIndicator size="small" color={colors.moss} />
            ) : (
              <Ionicons name="download-outline" size={17} color={colors.moss} />
            )}
            <Text style={styles.webDownloadText}>{t('documents.reader.download')}</Text>
          </Pressable>
        )}
      </View>
      {React.createElement('iframe', {
        src,
        title: slug,
        style: { flex: 1, width: '100%', height: '100%', border: 0 },
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.parchment },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 8,
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.hair,
  },
  webDownload: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6 },
  webDownloadText: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.moss },
  headerIcon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: fonts.serif, fontSize: 18, color: colors.ink, letterSpacing: -0.2 },
  subtitle: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 1 },
  indicatorRow: {
    paddingHorizontal: 20,
    paddingVertical: 6,
    backgroundColor: colors.paper2,
    borderBottomWidth: 1,
    borderBottomColor: colors.hair,
  },
  indicator: { fontFamily: fonts.mono, fontSize: 11, color: colors.ink2, letterSpacing: 0.6 },
  indicatorPreview: { color: colors.clay },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  stateCard: {
    alignSelf: 'stretch',
    paddingHorizontal: 20,
    paddingVertical: 24,
    alignItems: 'center',
    gap: 10,
  },
  stateTitle: {
    fontFamily: fonts.serif,
    fontSize: 20,
    color: colors.ink,
    textAlign: 'center',
  },
  stateBody: {
    fontFamily: fonts.sans,
    fontSize: 13.5,
    color: colors.ink2,
    lineHeight: 20,
    textAlign: 'center',
  },
  stateDetail: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: colors.ink3,
    textAlign: 'center',
  },
  wallWrap: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 14 },
  wall: { paddingHorizontal: 20, paddingVertical: 20, borderRadius: radii.lg },
  wallClose: { position: 'absolute', top: 12, right: 12, zIndex: 1 },
  wallTitle: {
    fontFamily: fonts.serif,
    fontSize: 20,
    color: colors.ink,
    letterSpacing: -0.2,
    paddingRight: 24,
  },
  wallBody: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink2, lineHeight: 20, marginTop: 8 },
  wallRemaining: {
    fontFamily: fonts.mono,
    fontSize: 11.5,
    color: colors.clay,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 10,
  },
  wallHint: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, lineHeight: 19, marginTop: 10 },
  wallPillWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  wallPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.moss,
  },
  wallPillText: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.white },
  bottomBar: {
    paddingHorizontal: 14,
    paddingTop: 10,
    backgroundColor: colors.paper,
    borderTopWidth: 1,
    borderTopColor: colors.hair,
  },
});

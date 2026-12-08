import { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { isAttachedAccount } from '@/services/authApi';
import { isTeachingRefusal, listTeachingCourses, type TeachingCourseSummary } from '@/services/assemblyApi';
import { readOwned, subscribeOwned, writeOwned } from '@/services/offline/ownedStore';
import { getNetworkSnapshot } from '@/services/offline/network';
import { TEACHING_COURSES } from '@/services/offline/teachingLocal';
import { studyMenuVisible, useStudyPackage } from '@/services/offline/studyPackage';
import { hasLiveLocalCopy, useStudyLocal } from '@/services/offline/studyLocal';

/** Ce que la carte « Reprendre » de l'accueil propose (plan FIN §5.3, JP 06/11). */
export type TeachingResume =
  | { kind: 'session'; sessionId: string; unitName: string }
  | { kind: 'chapter'; course: TeachingCourseSummary; chapterId: string }
  | { kind: 'start'; course: TeachingCourseSummary }
  | null;

/**
 * D-FIN-12 (JP 06/11) — ce que contient la tuile « Enseignement » : Le Message de Bertoua, les enseignements et Documents.
 * Partagé par l'accueil et `app/teaching/index`, pour qu'une seule règle décide de chaque entrée :
 * <ul>
 *   <li>Bertoua : mêmes conditions qu'avant — compte rattaché, `hasStudy` (D-ETU-50) et catalogue non vide (D-ETU-54) ;
 *       pastille « En cours » tant qu'une séance de l'assemblée est ouverte. D-HL (JP 07/12, lot OFF-1, contrat
 *       07_12_2026/02 §7.11) : tout vient du PAQUET hors ligne téléchargé par l'orchestrateur (`useStudyPackage`) et des
 *       copies locales (`useStudyLocal`) — plus aucun appel réseau pour la tuile (RG-HL-30), qui s'affiche dès la lecture
 *       locale ;</li>
 *   <li>Documents : mêmes conditions qu'avant — `hasDocuments` (RG-06) et compte rattaché (D-DOC-04) ;</li>
 *   <li>Enseignements : compte rattaché et `/courses` non vide. Aucun réglage par ministère : un ministère sans contenu ne
 *       voit rien (D-FIN-02).</li>
 * </ul>
 */
export function useTeachingHub() {
  const { me, hasDocuments, hasStudy: hasStudyModule } = useAuth();
  const userId = me?.id ?? null;
  // D-ETU-50 (JP 27/10) : étude gratuite — `hasStudy` ne dépend plus de l'abonnement STUDY (tout compte rattaché,
  // voir AuthContext) ; D-ETU-28 levée pour la tuile.
  const attached = isAttachedAccount(me);
  const studyAllowed = hasStudyModule && attached;
  const documents = hasDocuments && attached;

  // D-ETU-54 (JP 27/10) : la tuile n'apparaît que si le catalogue est non vide. D-HL (JP 07/12, §7.11) : lu dans le
  // contenu téléchargé (`studyMenuVisible`) dès la lecture locale. Un refus de droit du serveur (403 MODULE_ACCESS_DENIED
  // si la plateforme coupe STUDY) y écrit un contenu vide : tuile masquée. Paquet du compte pas encore relu : null
  // (tuile en attente) ; aucun contenu sur le téléphone (premier lancement hors ligne) : règle d'avant (`cur ?? true`
  // sur une panne) — la tuile s'affiche et l'écran dit « pas encore sur ce téléphone ».
  const pkg = useStudyPackage();
  const local = useStudyLocal();
  const pkgLoaded = !!userId && pkg.ownerId === userId;
  const studyCatalog: boolean | null = !pkgLoaded ? null : (studyMenuVisible(pkg.content) ?? true);
  // Plan 21/10 (§6.3) — pastille « En cours » : une séance non terminée dans une assemblée du compte (état
  // téléchargé), ou (D-HL, JP 07/12) une copie locale du jour en saisie ou en correction.
  const liveSession = useMemo(() => {
    const live = pkgLoaded ? pkg.state?.assemblies.find((a) => a.currentSession != null) : null;
    return live?.currentSession ? { sessionId: live.currentSession.id, unitName: live.unitName } : null;
  }, [pkgLoaded, pkg.state]);
  const liveLocal = pkgLoaded && local.ownerId === userId && hasLiveLocalCopy(local);
  // Liés au compte : un changement de session ne montre jamais les cours du compte précédent.
  const [loaded, setLoaded] = useState<{ userId: string; courses: TeachingCourseSummary[] } | null>(null);
  const courses = useMemo(
    () => (attached && loaded && loaded.userId === userId ? loaded.courses : null),
    [attached, loaded, userId],
  );

  // D-HL-26 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.2) : LOCAL D'ABORD — la liste gardée (`teaching.courses`,
  // écrite aussi par la tâche `teaching.pack`) s'affiche tout de suite, puis se revalide si le réseau est là. Une panne
  // ou une session expirée n'efface rien ; un refus du serveur vide la liste (règle FIN).
  const loadCourses = useCallback(async () => {
    if (!attached || !userId) return;
    const local = await readOwned<TeachingCourseSummary[]>(userId, TEACHING_COURSES);
    if (Array.isArray(local?.value)) {
      const known = local.value;
      setLoaded((cur) => (cur && cur.userId === userId ? cur : { userId, courses: known }));
    }
    if (!getNetworkSnapshot().netOnline) {
      setLoaded((cur) => (cur && cur.userId === userId ? cur : { userId, courses: [] }));
      return;
    }
    try {
      const list = await listTeachingCourses();
      setLoaded({ userId, courses: list });
      void writeOwned(userId, TEACHING_COURSES, list);
    } catch (e) {
      if (isTeachingRefusal(e)) {
        setLoaded({ userId, courses: [] });
        void writeOwned(userId, TEACHING_COURSES, []);
      } else {
        // Lot FIN (JP 06/11) : une panne ou une session expirée n'efface rien, le dernier parcours connu reste ouvert.
        setLoaded((cur) => (cur && cur.userId === userId ? cur : { userId, courses: [] }));
      }
    }
  }, [attached, userId]);

  // D-HL-26 (JP 07/12) : la tâche `teaching.pack` réécrit la liste en arrière-plan — l'écran suit sans attendre un focus.
  useEffect(() => {
    if (!attached || !userId) return;
    return subscribeOwned((owner, resource) => {
      if (owner !== userId || resource !== TEACHING_COURSES) return;
      void readOwned<TeachingCourseSummary[]>(userId, TEACHING_COURSES).then((env) => {
        if (Array.isArray(env?.value)) setLoaded({ userId, courses: env.value });
      });
    });
  }, [attached, userId]);

  // D-HL (JP 07/12) : l'étude n'a plus d'appel ici — l'orchestrateur télécharge son paquet (au premier plan, au retour
  // du réseau) ; seul le parcours des enseignements est relu.
  const reload = useCallback(async () => {
    await loadCourses();
  }, [loadCourses]);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  const study = studyAllowed && studyCatalog === true;
  const courseList = useMemo(() => courses ?? [], [courses]);

  // Une entrée encore inconnue : le nom de la tuile attend avant de se résoudre sur « une seule entrée ».
  const pending = attached && (courses === null || (studyAllowed && studyCatalog === null));
  const entryCount = (study ? 1 : 0) + (documents ? 1 : 0) + courseList.length;

  // Plan FIN §5.3 et contrat §11.1 : séance Bertoua ouverte, sinon chapitre en cours (le plus récemment lu), sinon
  // enseignement jamais ouvert, dans l'ordre du serveur (D-FIN-05 : l'usage). Tout terminé : pas de carte.
  const resume: TeachingResume = useMemo(() => {
    if (study && liveSession) return { kind: 'session', ...liveSession };
    const started = courseList
      .filter((c) => c.nextChapterId && c.lastActivityAt)
      .sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''));
    const course = started[0];
    if (course?.nextChapterId) return { kind: 'chapter', course, chapterId: course.nextChapterId };
    const fresh = courseList.find((c) => c.nextChapterId && !c.lastActivityAt);
    return fresh ? { kind: 'start', course: fresh } : null;
  }, [study, liveSession, courseList]);

  return {
    attached,
    study,
    studyLive: study && (liveSession != null || liveLocal),
    documents,
    courses: courseList,
    pending,
    entryCount,
    resume,
    reload,
  };
}

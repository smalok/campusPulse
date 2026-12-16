import type { Auth, DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

let authInstancePromise: Promise<Auth> | null = null;

async function getAdminAuth(): Promise<Auth> {
  if (!authInstancePromise) {
    authInstancePromise = (async () => {
      const [{ initializeApp, getApps, getApp }, { getAuth }] = await Promise.all([
        import('firebase-admin/app'),
        import('firebase-admin/auth'),
      ]);
      const adminApp = getApps().length
        ? getApp()
        : initializeApp({
            projectId: firebaseConfig.projectId,
          });
      return getAuth(adminApp);
    })();
  }
  return authInstancePromise;
}

export async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken> {
  const adminAuth = await getAdminAuth();
  return adminAuth.verifyIdToken(token);
}

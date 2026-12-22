import { createContext, useContext, useEffect, useState } from 'react';
import { User, signInWithEmailAndPassword, signOut, sendEmailVerification } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { doc, getDoc, getFirestore } from 'firebase/firestore';
import { analyticsService } from '@/services/analytics';
import { api } from '@/lib/api';
import { prefetchEntitlementsMe, clearEntitlementsCache } from '@/lib/entitlements';
import { clearIncentivesCache } from '@/components/map/stateIncentives';
import * as Sentry from '@sentry/react'

const TEMP_UNVERIFIED_SESSION_KEY = "epsa_allow_unverified_session";

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  isAuthenticated: boolean;
  userRole: string | null;
  /** Firestore users/{uid}.organizationId; null until loaded or when the user has none. */
  organizationId: string | null;
  refreshToken: () => Promise<string | null>;
  getToken: () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [tokenRefreshTimer, setTokenRefreshTimer] = useState<NodeJS.Timeout | null>(null);
  const [sessionStartTime, setSessionStartTime] = useState<number | null>(null);

  const syncEmailVerificationStatus = async (token?: string) => {
    try {
      const currentUser = auth.currentUser;
      if (!currentUser?.emailVerified) return;
      const idToken = token || await currentUser.getIdToken(true);
      localStorage.setItem('token', idToken);
      await api.post('/auth/sync-email-verification', { idToken });
    } catch (error) {
      console.warn('Failed to sync email verification status:', error);
    }
  };

  // Function to get current token (uses cached token if valid)
  const getToken = async (): Promise<string | null> => {
    try {
      if (user) {
        const token = await user.getIdToken(false); // Don't force refresh
        return token;
      }
      return null;
    } catch (error) {
      console.error('Error getting token:', error);
      return null;
    }
  };

  // Function to refresh token
  const refreshToken = async (): Promise<string | null> => {
    try {
      if (user) {
        const token = await user.getIdToken(true);
        localStorage.setItem('token', token);
        return token;
      }
      return null;
    } catch (error) {
      console.error('Error refreshing token:', error);
      return null;
    }
  };

  // Function to set up automatic token refresh
  const setupTokenRefresh = (currentUser: User) => {
    // Clear existing timer
    if (tokenRefreshTimer) {
      clearInterval(tokenRefreshTimer);
    }

    // Refresh token every 50 minutes (Firebase tokens expire after 1 hour)
    const timer = setInterval(async () => {
      try {
        const token = await currentUser.getIdToken(true);
        localStorage.setItem('token', token);
        console.log('Token refreshed automatically');
      } catch (error) {
        console.error('Failed to refresh token:', error);
        // If refresh fails, sign out user
        await signOut(auth);
      }
    }, 50 * 60 * 1000); // 50 minutes

    setTokenRefreshTimer(timer);
  };

  useEffect(() => {
    // Listen for Firebase auth state changes
    const unsubscribe = auth.onAuthStateChanged(async (user) => {
      if (user) {
        const isPasswordUser = user.providerData.some((p) => p.providerId === "password");
        const allowUnverifiedSession = sessionStorage.getItem(TEMP_UNVERIFIED_SESSION_KEY) === "1";

        // Hard block unverified email/password users from app session/token.
        // Allow a temporary session only for registration flow to send verification email.
        if (isPasswordUser && !user.emailVerified && !allowUnverifiedSession) {
          localStorage.removeItem('token');
          setUser(null);
          setUserRole(null);
          setOrganizationId(null);
          try { await signOut(auth); } catch {}
          setLoading(false);
          return;
        }

        // Temporary unverified session should not create app token/session.
        if (isPasswordUser && !user.emailVerified && allowUnverifiedSession) {
          setLoading(false);
          return;
        }

        setUser(user);
        prefetchEntitlementsMe();
        
        // Set Sentry user context for better triage
        try {
          Sentry.setUser({ id: user.uid, email: user.email || undefined });
        } catch {}
        
        // Track session start
        const startTime = Date.now();
        setSessionStartTime(startTime);
        // Do not log GA built-in session_start manually
        
        // Get user role from Firestore
        try {
          const db = getFirestore();
          const userDoc = await getDoc(doc(db, 'users', user.uid));
          if (userDoc.exists()) {
            const userData = userDoc.data();
            const role = userData.role || null;
            setUserRole(role);
            setOrganizationId(
              typeof userData.organizationId === 'string' && userData.organizationId
                ? userData.organizationId
                : null
            );
            
            // Set user properties in analytics (using email as primary identifier in PostHog)
            analyticsService.setUser(user.uid, {
              role: role,
              email_id: user.email || undefined, // Pass email for PostHog identification
              // Add other user properties as needed
            });
          } else {
            setOrganizationId(null);
            // Set user even if no Firestore doc exists yet (include email)
            analyticsService.setUser(user.uid, {
              email_id: user.email || undefined, // Pass email for PostHog identification
            });
          }

          // Get the Firebase ID token and store it
          const token = await user.getIdToken(true); // Force refresh
          localStorage.setItem('token', token);
          if (user.emailVerified) {
            await syncEmailVerificationStatus(token);
          }
          
          // Set up automatic token refresh
          setupTokenRefresh(user);
        } catch (error) {
          console.error('Error fetching user data:', error);
          setUserRole(null);
          setOrganizationId(null);
          // Still set user in analytics even if Firestore fetch fails (include email)
          analyticsService.setUser(user.uid, {
            email_id: user.email || undefined, // Pass email for PostHog identification
          });
        }
      } else {
        // Store user info for analytics before clearing
        const prevUser = user as User | null;

        // Track session end if there was a session
        if (sessionStartTime !== null && prevUser) {
          const sessionDuration = Math.floor((Date.now() - sessionStartTime) / 1000); // Convert to seconds
          const userEmail = prevUser.email;
          
          // Track session end
          analyticsService.trackSessionEnd(sessionDuration, {
            user_id: prevUser.uid,
            email_id: userEmail || undefined,
          });
          
          // Track active session with time spent (for user activity tracking)
          if (userEmail) {
            analyticsService.trackActiveSession(userEmail, sessionDuration);
          }
          
          setSessionStartTime(null);
        }

        setUser(null);
        setUserRole(null);
        setOrganizationId(null);
        clearEntitlementsCache();
        clearIncentivesCache();
        localStorage.removeItem('token');
        analyticsService.clearUser();
        try { Sentry.setUser(null as any); } catch {}
        
        // Clear token refresh timer
        if (tokenRefreshTimer) {
          clearInterval(tokenRefreshTimer);
          setTokenRefreshTimer(null);
        }
      }
      
      setLoading(false);
    });

    return () => {
      // Track session end on unmount if there was a session
      if (sessionStartTime !== null && user) {
        const sessionDuration = Math.floor((Date.now() - sessionStartTime) / 1000);
        const userEmail = user.email;
        
        analyticsService.trackSessionEnd(sessionDuration, {
          user_id: user.uid,
          email_id: userEmail || undefined,
          end_reason: 'unmount'
        });
        
        // Track active session with time spent
        if (userEmail) {
          analyticsService.trackActiveSession(userEmail, sessionDuration);
        }
      }

      unsubscribe();
      if (tokenRefreshTimer) {
        clearInterval(tokenRefreshTimer);
      }
    };
  }, []);

  const login = async (email: string, password: string) => {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    await userCredential.user.reload();
    if (!userCredential.user.emailVerified) {
      try {
        await sendEmailVerification(userCredential.user, {
          url: `${window.location.origin}/auth/reset-password`
        });
      } catch (error) {
        console.warn('Failed to send verification email during login:', error);
      }
      await signOut(auth);
      throw new Error('EMAIL_NOT_VERIFIED');
    }
    const token = await userCredential.user.getIdToken(true);
    await syncEmailVerificationStatus(token);
    localStorage.setItem('token', token);
  };

  const logout = async () => {
    if (tokenRefreshTimer) {
      clearInterval(tokenRefreshTimer);
      setTokenRefreshTimer(null);
    }
    await signOut(auth);
    localStorage.removeItem('token');
  };

  const value = {
    user,
    loading,
    login,
    logout,
    isAuthenticated: !!user,
    userRole,
    organizationId,
    refreshToken,
    getToken,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
} 
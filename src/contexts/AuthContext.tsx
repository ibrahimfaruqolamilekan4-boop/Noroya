import React, { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { UserProfile } from '../types';

import { toast } from 'react-hot-toast';
import {
  isStrictGmail,
  GMAIL_ONLY_ERROR_MESSAGE,
  EMAIL_CONFIRMATION_REQUIRED_MESSAGE,
  BANNED_ACCOUNT_MESSAGE,
} from '../lib/emailValidation';

interface AuthContextType {
  user: UserProfile | null;
  loading: boolean;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  setSimulatedUser: (profile: UserProfile | null) => void;
  updateLocalProfile: (patch: Partial<UserProfile>) => void;
}

export const ADMIN_EMAILS = [
  'ibrahimfaruqolamilekan4@gmail.com',
  'adewaleogunkeye200@gmail.com',
  'jeffholland299@gmail.com',
  'triumphanttosin@gmail.com'
];

export const isAnyAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email.toLowerCase().trim());
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

  // Expose a helper to set a simulated session
  const setSimulatedUser = (profile: UserProfile | null) => {
    if (profile) {
      localStorage.setItem('vtu_simulated_user', JSON.stringify(profile));
      setUserProfile(profile);
    } else {
      localStorage.removeItem('vtu_simulated_user');
      setUserProfile(null);
    }
    setLoading(false);
  };

  const updateLocalProfile = (patch: Partial<UserProfile>) => {
    setUserProfile(prev => {
      if (!prev) return prev;
      const updated = { ...prev, ...patch };
      try {
        localStorage.setItem(`vtu_user_cache_${prev.uid}`, JSON.stringify(updated));
      } catch (_) {}
      return updated;
    });
  };

  useEffect(() => {
    let unsubProfile: (() => void) | null = null;

    // Check if there is a simulated user first
    const savedUser = localStorage.getItem('vtu_simulated_user');
    if (savedUser) {
      try {
        const parsed = JSON.parse(savedUser);
        setUserProfile(parsed);
        setLoading(false);
      } catch (err) {
        localStorage.removeItem('vtu_simulated_user');
      }
    }

    // Set up Supabase Auth Session listener
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (unsubProfile) {
        unsubProfile();
        unsubProfile = null;
      }

      const isSimulated = localStorage.getItem('vtu_simulated_user') !== null;

      if (session?.user) {
        localStorage.removeItem('vtu_simulated_user');
        const sbUser = session.user;
        const cleanEmail = String(sbUser.email || '').toLowerCase().trim();

        const forceReject = async (msg: string) => {
          localStorage.removeItem(`vtu_user_cache_${sbUser.id}`);
          localStorage.removeItem('vtu_simulated_user');
          setUserProfile(null);
          setLoading(false);
          toast.error(msg, { id: 'auth-policy-reject', duration: 6000 });
          await supabase.auth.signOut().catch(() => {});
        };

        // 1. Strict Gmail-only check (blocks non-Gmail and '+' alias accounts)
        if (!isStrictGmail(cleanEmail)) {
          await forceReject(GMAIL_ONLY_ERROR_MESSAGE);
          return;
        }

        // 2. Require confirmed email before entering the dashboard
        const isConfirmed = Boolean((sbUser as any).email_confirmed_at || (sbUser as any).confirmed_at);
        if (!isConfirmed) {
          await forceReject(EMAIL_CONFIRMATION_REQUIRED_MESSAGE);
          return;
        }

        // 3. Server-authoritative access check (verifies Gmail, confirmation, and ban blacklist)
        let serverIsAdmin = false;
        if (session.access_token) {
          try {
            const accessRes = await fetch('/api/auth/access-check', {
              headers: { Authorization: `Bearer ${session.access_token}` },
            });
            if (accessRes.status === 403 || accessRes.status === 401) {
              const accessData = await accessRes.json().catch(() => ({}));
              await forceReject(
                accessData?.reason || (accessData?.code === 'banned' ? BANNED_ACCOUNT_MESSAGE : GMAIL_ONLY_ERROR_MESSAGE)
              );
              return;
            }
            if (accessRes.ok) {
              const accessData = await accessRes.json().catch(() => ({}));
              serverIsAdmin = Boolean(accessData?.isAdmin || accessData?.isEsimAdmin);
            }
          } catch (_) {
            // Transient network error — continue to profile ban check below
          }
        }

        // OPTIMISTIC LOAD: Check for cached real profile to unblock UI immediately
        const cachedRealUser = localStorage.getItem(`vtu_user_cache_${sbUser.id}`);
        if (cachedRealUser) {
          try {
            const parsedCache = JSON.parse(cachedRealUser);
            if (String(parsedCache?.role || '').toLowerCase() === 'banned') {
              await forceReject(BANNED_ACCOUNT_MESSAGE);
              return;
            }
            setUserProfile(parsedCache);
            setLoading(false);
          } catch (_e) {}
        } else {
          setUserProfile({
            uid: sbUser.id,
            email: cleanEmail,
            fullName: sbUser.user_metadata?.fullName || sbUser.user_metadata?.name || cleanEmail.split('@')[0] || 'User',
            balance: 0,
            wallet_balance: 0,
            role: (serverIsAdmin || isAnyAdminEmail(cleanEmail)) ? 'admin' : 'user',
            referralCode: '',
            phoneNumber: '',
            transactionPin: '',
            createdAt: new Date().toISOString()
          });
          setLoading(false);
        }

        // Fetch profile from Supabase db
        let sbProfile: any = null;
        try {
          const { data, error } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', sbUser.id)
            .maybeSingle();
          if (!error && data) {
            sbProfile = data;
          }
        } catch (e) {
          console.warn("Could not load from Supabase profiles:", e);
        }

        if (String(sbProfile?.role || '').toLowerCase() === 'banned' || String(sbProfile?.user_role || '').toLowerCase() === 'banned') {
          await forceReject(BANNED_ACCOUNT_MESSAGE);
          return;
        }

        if (!sbProfile) {
          try {
            const { data, error } = await supabase
              .from('users')
              .select('*')
              .eq('id', sbUser.id)
              .maybeSingle();
            if (!error && data) {
              sbProfile = data;
            }
          } catch (e) {
            console.warn("Could not load from Supabase users table:", e);
          }
        }

        if (!sbProfile) {
          try {
            const generatedCode = `NORODATA-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;
            // Never set role or wallet_balance from client
            const recoveryPayload = {
              id: sbUser.id,
              email: cleanEmail,
              name: sbUser.user_metadata?.fullName || sbUser.user_metadata?.name || cleanEmail.split('@')[0] || 'User',
              username: cleanEmail.split('@')[0] || `user_${Date.now()}`,
              phone_number: sbUser.user_metadata?.phone_number || '',
              referral_code: generatedCode,
            };
            await supabase.from('profiles').insert([recoveryPayload]);
            sbProfile = { ...recoveryPayload, wallet_balance: 0, role: 'user' };
          } catch (recoveryErr) {
            console.error("Failed to create missing user profile:", recoveryErr);
          }
        }

        const initialBalance = sbProfile?.wallet_balance !== undefined ? sbProfile.wallet_balance : (sbProfile?.balance ?? 0);
        const defaultProfile: UserProfile = {
          uid: sbUser.id,
          email: cleanEmail,
          fullName: sbProfile?.name || sbProfile?.username || sbUser.user_metadata?.fullName || sbUser.user_metadata?.full_name || 'User',
          balance: initialBalance,
          wallet_balance: initialBalance,
          role: ((serverIsAdmin || isAnyAdminEmail(cleanEmail)) ? 'admin' : (sbProfile?.role || sbProfile?.user_role || 'user')),
          referralCode: sbProfile?.referral_code || '',
          phoneNumber: sbProfile?.phone_number || '',
          phone_number: sbProfile?.phone_number || '',
          transactionPin: sbProfile?.transaction_pin || '',
          createdAt: sbProfile?.createdAt || sbProfile?.created_at || new Date().toISOString()
        };

        setUserProfile(defaultProfile);
        localStorage.setItem(`vtu_user_cache_${sbUser.id}`, JSON.stringify(defaultProfile));
        setLoading(false);

        const fetchLatestSupabaseProfile = async () => {
          try {
            const { data, error } = await supabase
              .from('profiles')
              .select('*')
              .eq('id', sbUser.id)
              .maybeSingle();

            if (!error && data) {
              if (String(data.role || '').toLowerCase() === 'banned' || String(data.user_role || '').toLowerCase() === 'banned') {
                await forceReject(BANNED_ACCOUNT_MESSAGE);
                return;
              }
              setUserProfile(prev => {
                const base = prev || defaultProfile;
                const latestBalance = data.wallet_balance !== undefined ? data.wallet_balance : (data.balance ?? base.balance);
                const resolvedRole = (serverIsAdmin || isAnyAdminEmail(cleanEmail)) ? 'admin' : (data.role || base.role);
                const updatedProfile = {
                  ...base,
                  fullName: data.name || data.username || base.fullName,
                  balance: latestBalance,
                  wallet_balance: latestBalance,
                  role: resolvedRole,
                  phoneNumber: data.phone_number || base.phoneNumber,
                  phone_number: data.phone_number || (base as any).phone_number || base.phoneNumber,
                  transactionPin: data.transaction_pin || base.transactionPin,
                };
                localStorage.setItem(`vtu_user_cache_${sbUser.id}`, JSON.stringify(updatedProfile));
                return updatedProfile;
              });
            }
          } catch (err) {
            console.warn("Error background polling user profile from Supabase:", err);
          }
        };

        // Check promoted marketplace admins using verified Bearer token only
        if (session.access_token) {
          fetch('/api/marketplace/admins', {
            headers: { Authorization: `Bearer ${session.access_token}` }
          })
            .then(r => r.ok ? r.json() : null)
            .then(admData => {
              if (admData?.isCallerAdmin) {
                setUserProfile(prev => prev ? { ...prev, role: 'admin' } : prev);
              }
            })
            .catch(() => {});
        }

        // 1. Establish a real-time Postgres changes listener in Supabase for immediate balance updates
        const channel = supabase
          .channel(`profiles-realtime-${sbUser.id}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'profiles',
              filter: `id=eq.${sbUser.id}`
            },
            (payload) => {
              console.log('⚡ [Supabase Realtime Sync]: User profile update received!', payload);
              if (payload.new) {
                const updated = payload.new as any;
                setUserProfile(prev => {
                  const base = prev || defaultProfile;
                  const latestBalance = updated.wallet_balance !== undefined ? updated.wallet_balance : (updated.balance ?? base.balance);
                  const resolvedRole = isAnyAdminEmail(sbUser.email) ? 'admin' : (updated.role || base.role);
                  const newProfile = {
                    ...base,
                    fullName: updated.name || updated.username || base.fullName,
                    balance: latestBalance,
                    wallet_balance: latestBalance,
                    role: resolvedRole,
                    phoneNumber: updated.phone_number || base.phoneNumber,
                    phone_number: updated.phone_number || (base as any).phone_number || base.phoneNumber,
                    transactionPin: updated.transaction_pin || base.transactionPin,
                  };
                  localStorage.setItem(`vtu_user_cache_${sbUser.id}`, JSON.stringify(newProfile));
                  return newProfile;
                });
              }
            }
          )
          .subscribe();

        // 2. Set up a bulletproof background polling interval (every 8 seconds) in case Realtime replication is disabled
        const pollInterval = setInterval(fetchLatestSupabaseProfile, 8000);

        unsubProfile = () => {
          channel.unsubscribe();
          clearInterval(pollInterval);
        };
      } else {
        if (!isSimulated) {
          setUserProfile(null);
          setLoading(false);
        }
      }
    });

    return () => {
      subscription.unsubscribe();
      if (unsubProfile) {
        unsubProfile();
      }
    };
  }, []);

  const signInWithGoogle = async () => {
    localStorage.removeItem('vtu_simulated_user');
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin
      }
    });
    if (error) throw error;
  };

  const signOut = async () => {
    if (userProfile) {
      localStorage.removeItem(`vtu_user_cache_${userProfile.uid}`);
    }
    localStorage.removeItem('vtu_simulated_user');
    await supabase.auth.signOut();
    setUserProfile(null);
  };

  return (
    <AuthContext.Provider value={{ user: userProfile, loading, signInWithGoogle, signOut, setSimulatedUser, updateLocalProfile }}>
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

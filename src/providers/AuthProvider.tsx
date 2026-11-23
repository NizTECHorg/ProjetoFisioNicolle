import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase/client'
import { confirmFromInitialUrl, initialUrlHasAuthCallback } from '@/lib/auth/confirmCallback'
import { fetchProfile, setActiveSpace, signOut as authSignOut } from '@/services/auth.service'
import { fetchMembership } from '@/services/team.service'
import { isPendingTherapist } from '@/lib/accountAccess'
import { apagarTodosRascunhos } from '@/lib/rascunhosLocais'
import { hasActiveSubscriptionAccess } from '@/lib/subscriptionPlans'
import { AuthContext, type AuthContextValue } from '@/hooks/useAuth'
import type { AccountSpace, ClinicProfile, Membership } from '@/types/account'

/** Avisa as outras abas que o lado mudou (senão uma aba antiga criaria dados no lado errado). */
const CANAL_LADO = 'fluxo-lado-da-conta'

interface AuthProviderProps {
  children: React.ReactNode
}

export function AuthProvider({ children }: AuthProviderProps) {
  const queryClient = useQueryClient()
  const seenUserId = useRef<string | null | undefined>(undefined)
  const [session, setSession] = useState<Session | null>(null)
  const [sessionLoaded, setSessionLoaded] = useState(false)
  const [profile, setProfile] = useState<ClinicProfile | null>(null)
  const [membership, setMembership] = useState<Membership | null>(null)
  const [profileLoading, setProfileLoading] = useState(false)

  useEffect(() => {
    let mounted = true

    void (async () => {
      if (initialUrlHasAuthCallback()) {
        await confirmFromInitialUrl()
      }
      const { data } = await supabase.auth.getSession()
      if (!mounted) return
      setSession(data.session)
      setSessionLoaded(true)
    })()

    // IMPORTANTE: este callback precisa ser síncrono. Fazer await de consultas
    // ao banco aqui causa deadlock no lock interno de auth do supabase-js
    // (o spinner infinito no login). O perfil é carregado no efeito abaixo.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, newSession) => {
      if (!mounted) return
      setSession(newSession)
      setSessionLoaded(true)
    })

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
  }, [])

  const userId = session?.user.id ?? null

  useEffect(() => {
    if (!sessionLoaded) return
    if (seenUserId.current !== undefined && seenUserId.current !== userId) {
      queryClient.clear()
    }
    seenUserId.current = userId
  }, [queryClient, sessionLoaded, userId])

  useEffect(() => {
    if (!userId) {
      setProfile(null)
      setMembership(null)
      setProfileLoading(false)
      return
    }

    let cancelled = false
    setProfileLoading(true)

    void Promise.all([
      fetchProfile(userId),
      fetchMembership(userId).catch(() => null),
    ]).then(([userProfile, userMembership]) => {
      if (cancelled) return
      setProfile(userProfile)
      setMembership(userMembership)
      setProfileLoading(false)
    })

    return () => {
      cancelled = true
    }
  }, [userId])

  const signOut = useCallback(async () => {
    queryClient.clear()
    await authSignOut()
    setSession(null)
    setProfile(null)
    setMembership(null)
    // Depois do formulário aberto desmontar (ele grava ao fechar): nada clínico fica no aparelho.
    window.setTimeout(apagarTodosRascunhos, 0)
  }, [queryClient])

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const canal = new BroadcastChannel(CANAL_LADO)
    canal.onmessage = () => window.location.reload()
    return () => canal.close()
  }, [])

  const switchSpace = useCallback(
    async (space: AccountSpace) => {
      await setActiveSpace(space)
      queryClient.clear()
      try {
        const canal = new BroadcastChannel(CANAL_LADO)
        canal.postMessage(space)
        canal.close()
      } catch {
        /* navegador sem BroadcastChannel: só esta aba recarrega */
      }
      // Recarrega do zero: nada do outro lado fica em memória.
      window.location.assign('/painel')
    },
    [queryClient],
  )

  const reloadProfile = useCallback(async () => {
    if (!userId) return
    const nextProfile = await fetchProfile(userId)
    setProfile(nextProfile)
  }, [userId])

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      profile,
      membership,
      isLoading: !sessionLoaded || profileLoading,
      // Fail-closed (D-03): pending, fisio-without-membership ou assinatura pendente nunca entra na clínica.
      isAuthenticated:
        !!session &&
        !!profile &&
        profile.isActive === true &&
        !isPendingTherapist(profile.realAccountType, membership?.status) &&
        !(profile.realAccountType === 'fisioterapeuta' && membership === null) &&
        hasActiveSubscriptionAccess(profile.realAccountType, profile.subscriptionStatus),
      signOut,
      reloadProfile,
      switchSpace,
    }),
    [session, profile, membership, sessionLoaded, profileLoading, signOut, reloadProfile, switchSpace],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

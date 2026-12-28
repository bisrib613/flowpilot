import { useEffect, useMemo, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import AccountsView from "./components/AccountsView"
import AccountFormDialog from "./components/modals/AccountFormDialog"
import BulkShareDialog from "./components/modals/BulkShareDialog"
import DeleteAccountDialog from "./components/modals/DeleteAccountDialog"
import FlowImportLoginDialog from "./components/modals/FlowImportLoginDialog"
import DownloadNotice from "./components/DownloadNotice"
import BulkVideo from "./components/BulkVideo"
import AffiliatePage from "./components/affiliate/AffiliatePage"
import ConsoleLog from "./components/ConsoleLog"
import FacebookPageView from "./components/FacebookPageView"
import FlowShell from "./components/FlowShell"
import MotionControl from "./components/MotionControl"
import ProfileSwitcher from "./components/ProfileSwitcher"
import PromptLibrary from "./components/PromptLibrary"
import SettingsView from "./components/settings/SettingsView"
import Sidebar from "./components/Sidebar"
import UpdateNotice from "./components/UpdateNotice"
import MoreMenu from "./components/MoreMenu"
import { Icon } from "./components/ui"
import { useDialogFocus } from "./components/useDialogFocus"
import { useBookmarks } from "./hooks/useBookmarks"
import { useProfileDragReorder } from "./hooks/useProfileDragReorder"
import { loadAccounts, saveAccounts } from "./services/account-store"
import {
  availableSharedSources,
  defaultSortDirection,
  readProfileSort,
  sortProfileCards,
  type ProfileSort,
  type ProfileSortKey,
} from "./services/profile-features"
import {
  requiresManualSharedSignIn,
  SERVICES,
  SERVICE_IDS,
  supportsGoogleSession,
  usesFlowSessionDirectly,
  type ServiceId,
} from "./services/service-registry"
import { generateIndonesianName } from "./services/signup-name"
import {
  forgetWorkspaces,
  profileCloseTargets,
  rememberWorkspace,
  resumableAccount,
  type ProfileCloseMode,
  type WorkspaceMemory,
} from "./services/workspace-policy"
import {
  serviceOf,
  type Account,
  type AppView,
  type BookmarkServiceId,
} from "./types"

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

export default function App() {
  const [downloadNotice, setDownloadNotice] = useState("")
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<string>("flowpilot-download", (event) => setDownloadNotice(event.payload))
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch((error) => console.error("Download status listener failed", error))
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  const [accounts, setAccounts] = useState<Account[]>([])
  const { bookmarksByService, saveBookmark, deleteBookmark } = useBookmarks()
  const [settingsTab, setSettingsTab] = useState("general")
  const [logSource, setLogSource] = useState<"all" | "affiliate">("all")
  const [activeService, setActiveService] = useState<ServiceId>("flow")
  const [sortByService, setSortByService] = useState<Record<ServiceId, ProfileSort>>(() =>
    SERVICE_IDS.reduce((record, service) => {
      record[service] = readProfileSort(service)
      return record
    }, {} as Record<ServiceId, ProfileSort>)
  )
  const profileSort = sortByService[activeService]
  const [accountsLoaded, setAccountsLoaded] = useState(false)
  const [accountStorageReady, setAccountStorageReady] = useState(false)
  const [accountStorageError, setAccountStorageError] = useState("")
  const [profile, setProfile] = useState<{ name: string; avatar: string | null }>(() => {
    try {
      return JSON.parse(localStorage.getItem("flowpilot-profile") || '{"name":"Flowpilot","avatar":null}')
    } catch {
      return { name: "Flowpilot", avatar: null }
    }
  })
  const [query, setQuery] = useState("")
  const [view, setView] = useState<AppView>("accounts")
  const [active, setActive] = useState<Account | null>(null)
  const [workspaceMemory, setWorkspaceMemory] = useState<WorkspaceMemory>({})
  const [workspaceClosing, setWorkspaceClosing] = useState(false)
  const [fullView, setFullView] = useState(false)
  const [dialog, setDialog] = useState<Account | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState("")
  const deleteLock = useRef(false)
  const [menu, setMenu] = useState<string | null>(null)
  const [cacheNotice, setCacheNotice] = useState("")
  const [flowScanRunning, setFlowScanRunning] = useState(false)
  const [flowScanResults, setFlowScanResults] = useState<Record<string, string>>({})
  const flowScanLock = useRef(false)
  const [clearingCacheId, setClearingCacheId] = useState<string | null>(null)
  const [clearingAllCaches, setClearingAllCaches] = useState(false)
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [bulkShareOpen, setBulkShareOpen] = useState(false)
  const [flowImportOpen, setFlowImportOpen] = useState(false)
  const [bulkShareSelected, setBulkShareSelected] = useState<string[]>([])
  const [bulkShareRunning, setBulkShareRunning] = useState(false)
  const [bulkShareService, setBulkShareService] = useState<ServiceId | null>(null)
  const [bulkShareProgress, setBulkShareProgress] = useState("")
  const [bulkShareResults, setBulkShareResults] = useState<Record<string, string>>({})
  const bulkShareStop = useRef(false)

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<{ accountId: string; status: string }>("flowpilot-bulk-login-action", (event) => {
      if (event.payload.status === "consent_required") {
        setBulkShareResults((current) => ({
          ...current,
          [event.payload.accountId]: "Google approval required: click Continue in the popup",
        }))
      }
    })
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch((error) => console.error("Bulk OAuth status listener failed", error))
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  const [newAccountName, setNewAccountName] = useState("")
  const [googleAccountEmail, setGoogleAccountEmail] = useState("")
  const [facebookMode, setFacebookMode] = useState<"normal" | "token">("normal")
  const [facebookToken, setFacebookToken] = useState("")
  const [accountSubmitting, setAccountSubmitting] = useState(false)
  const [flowSessionId, setFlowSessionId] = useState("")
  const [accountNameEdited, setAccountNameEdited] = useState(false)
  const [renamingAccount, setRenamingAccount] = useState<Account | null>(null)
  const [addAccountError, setAddAccountError] = useState("")
  const dialogReturnFocus = useRef<HTMLElement | null>(null)

  const rememberDialogTrigger = () => {
    const focused = document.activeElement as HTMLElement | null
    dialogReturnFocus.current = focused?.closest(".menu-wrap")?.querySelector<HTMLElement>("button.more") || focused
  }

  const handleRename = (a: Account) => {
    rememberDialogTrigger()
    setRenamingAccount(a)
    setNewAccountName(a.name)
    setGoogleAccountEmail(a.email || "")
    setAddAccountError("")
    setAddAccountOpen(true)
    setMenu(null)
  }

  const handleDelete = (a: Account) => {
    rememberDialogTrigger()
    setDeleteError("")
    setDialog(a)
    setMenu(null)
  }

  const confirmDelete = async () => {
    if (!dialog || deleteLock.current) return
    deleteLock.current = true
    setDeleting(true)
    setDeleteError("")
    const removing = dialog
    try {
      await saveAccounts(accounts)
      const profileCleaned = await invoke<boolean>("remove_workspace_account", {
        accountId: removing.id,
        service: serviceOf(removing),
      })
      if (!profileCleaned) {
        setCacheNotice(
          "The session folder is still in use. Close sign-in windows, restart Flowpilot, then delete the profile again."
        )
        setDialog(null)
        return
      }
      setAccounts((current) => current.filter((account) => account.id !== removing.id))
      setWorkspaceMemory((current) => forgetWorkspaces(current, "profile", serviceOf(removing), removing.id))
      if (active?.id === removing.id) {
        setActive(null)
        setFullView(false)
        setView("accounts")
      }
      setDialog(null)
    } catch (error) {
      console.error("Unable to remove account", error)
      setDeleteError("Could not delete this profile. Close its sign-in windows and try again.")
    } finally {
      deleteLock.current = false
      setDeleting(false)
    }
  }

  const handleClearAccountCache = async (a: Account) => {
    if (clearingCacheId || clearingAllCaches) return
    setMenu(null)
    setCacheNotice("")
    setClearingCacheId(a.id)
    try {
      await invoke("clear_workspace_cache", { accountId: a.id, service: serviceOf(a) })
      setCacheNotice(`Cache cleared for ${a.name}. Cookies and login were kept.`)
    } catch (error) {
      console.error("Unable to clear account cache", error)
      setCacheNotice(`Unable to clear cache for ${a.name}. Please try again.`)
    } finally {
      setClearingCacheId(null)
    }
  }

  const handleClearAllAccountCaches = async () => {
    if (clearingCacheId || clearingAllCaches) return
    setCacheNotice("")
    setClearingAllCaches(true)
    try {
      const clearedSessions = new Set<string>()
      for (const account of accounts) {
        const svc = serviceOf(account)
        const sessionKey = account.flowSessionId ? `flow-${account.flowSessionId}` : `${svc}-${account.id}`
        if (clearedSessions.has(sessionKey)) continue
        clearedSessions.add(sessionKey)
        setClearingCacheId(account.id)
        await invoke("clear_workspace_cache", { accountId: account.id, service: svc })
      }
      setCacheNotice(
        accounts.length === 0
          ? "No account caches to clear."
          : `Cleared caches for ${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}. Cookies and login were kept.`
      )
    } catch (error) {
      console.error("Unable to clear all account caches", error)
      setCacheNotice("Some account caches could not be cleared. Please try again.")
    } finally {
      setClearingCacheId(null)
      setClearingAllCaches(false)
    }
  }

  const checkAllFlowProfiles = async () => {
    if (flowScanLock.current || !accountStorageReady) return
    flowScanLock.current = true
    setFlowScanRunning(true)
    setActiveService("flow")
    setView("accounts")
    setFlowScanResults({})
    const target = accounts.filter((a) => serviceOf(a) === "flow")
    try {
      if (!(await invoke<boolean>("google_relogin_status"))) {
        setCacheNotice("Enable Google Flow auto re-login in Settings first.")
        return
      }
      for (const account of target) {
        setFlowScanResults((current) => ({ ...current, [account.id]: "Checking…" }))
        try {
          const status = await invoke<string>("check_flow_profile", { accountId: account.id })
          const label: Record<string, string> = {
            signed_in: "Signed in",
            no_previous_session: "Not previously signed in",
            relogin_unconfirmed: "Re-login attempted · verify manually",
            google_auth_pending: "Google sign-in pending · skipped",
            verification_skipped: "Skipped: CAPTCHA or verification required",
            unknown: "Could not confirm login status",
          }
          setFlowScanResults((current) => ({ ...current, [account.id]: label[status] || "Unknown status" }))
        } catch (error) {
          setFlowScanResults((current) => ({ ...current, [account.id]: `Check failed: ${String(error)}` }))
        }
      }
      setCacheNotice(`Checked ${target.length} Google Flow profile${target.length === 1 ? "" : "s"}. Review each result below.`)
    } catch (error) {
      setCacheNotice(`Could not begin Google Flow check: ${String(error)}`)
    } finally {
      flowScanLock.current = false
      setFlowScanRunning(false)
    }
  }

  const handleToggleFavorite = (a: Account) => {
    setAccounts((current) => current.map((x) => (x.id === a.id ? { ...x, favorite: !x.favorite } : x)))
    setMenu(null)
  }

  const saveProfileSort = (sort: ProfileSort) => {
    setSortByService((current) => ({ ...current, [activeService]: sort }))
    try {
      localStorage.setItem(`flowpilot-sort-${activeService}`, `${sort.key}:${sort.direction}`)
    } catch {
      /* optional preference */
    }
    clearDragOrder()
  }

  const changeProfileSort = (key: ProfileSortKey) => saveProfileSort({ key, direction: defaultSortDirection(key) })
  const reverseProfileSort = () =>
    saveProfileSort({ ...profileSort, direction: profileSort.direction === "asc" ? "desc" : "asc" })

  const openBulkShare = () => {
    rememberDialogTrigger()
    setBulkShareSelected([])
    setAddAccountError("")
    setBulkShareOpen(true)
    setMenu(null)
  }

  const createBulkSharedProfiles = async () => {
    if (!accountStorageReady || bulkShareRunning || !supportsGoogleSession(activeService) || !bulkShareSelected.length) return
    const eligible = new Set(shareableSources.map((source) => source.id))
    const sources = accounts.filter(
      (account) => serviceOf(account) === "flow" && eligible.has(account.id) && bulkShareSelected.includes(account.id)
    )
    const service = activeService
    setBulkShareService(service)
    const target = accounts.filter((account) => serviceOf(account) === service)
    const linked = new Set(target.map((account) => account.flowSessionId).filter(Boolean))
    const startOrder = Math.max(-1, ...target.map((account) => account.order)) + 1
    const now = Date.now()
    const additions = sources
      .filter((source) => !linked.has(source.id))
      .map(
        (source, index): Account => ({
          id: crypto.randomUUID(),
          name: source.name.slice(0, 80),
          email: null,
          avatarUrl: SERVICES[service].logo,
          avatar: "NF",
          favorite: false,
          order: startOrder + index,
          addedAt: now + index,
          service,
          flowSessionId: source.id,
        })
      )
    if (!additions.length) {
      setBulkShareOpen(false)
      return
    }

    const nextAccounts = [...accounts, ...additions]
    setBulkShareRunning(true)
    setBulkShareProgress("Saving linked profiles…")
    try {
      await saveAccounts(nextAccounts)
    } catch (error) {
      setAddAccountError(`Could not save shared profiles: ${String(error)}`)
      setBulkShareRunning(false)
      setBulkShareProgress("")
      return
    }
    setAccounts(nextAccounts)
    setBulkShareOpen(false)
    setBulkShareSelected([])
    setBulkShareResults({})
    bulkShareStop.current = false
    const statusLabels: Record<string, string> = {
      signed_in: "Signed in",
      invalid_session: "Invalid Flow session",
      needs_attention: "Needs attention: open the profile to continue",
      verification_required: "CAPTCHA required: open the profile to continue",
      signup_required: "Signup needs attention: open the profile to continue",
      onboarding_required: "Onboarding needs attention: open the profile to continue",
      reauth_required: "Service requested sign-in again: open the profile",
      consent_required: "Google approval pending: popup left open",
      login_unconfirmed: "Login not confirmed",
      login_button_not_found: "Google sign-in button not found",
    }
    try {
      for (let index = 0; index < additions.length; index++) {
        const account = additions[index]
        if (bulkShareStop.current) {
          setBulkShareResults((current) => ({ ...current, [account.id]: "Stopped" }))
          continue
        }
        if (requiresManualSharedSignIn(service)) {
          setBulkShareResults((current) => ({ ...current, [account.id]: "Profile added: open it to sign in" }))
          continue
        }
        setBulkShareProgress(`${index + 1} / ${additions.length} · ${account.name}`)
        setBulkShareResults((current) => ({ ...current, [account.id]: "Signing in…" }))
        try {
          const status = await invoke<string>("run_bulk_shared_login", {
            accountId: account.id,
            service,
            localName: await generateIndonesianName().catch(() => null),
          })
          setBulkShareResults((current) => ({
            ...current,
            [account.id]: statusLabels[status] || "Login not confirmed",
          }))
        } catch (error) {
          const invalid = String(error).includes("invalid_flow_session")
          setBulkShareResults((current) => ({
            ...current,
            [account.id]: invalid ? "Invalid Flow session" : `Login failed: ${String(error)}`,
          }))
        }
      }
    } finally {
      setBulkShareProgress("")
      setBulkShareRunning(false)
      setCacheNotice(
        `Created ${additions.length} shared ${SERVICES[service].shortName} profiles. Check the sign-in results; Google may require manual consent.`
      )
    }
  }

  const markProfileOpened = (account: Account) => {
    const timestamp = Date.now()
    setAccounts((current) =>
      current.map((item) => (item.id === account.id ? { ...item, lastOpenedAt: timestamp } : item))
    )
  }

  const openProfile = (account: Account) => {
    markProfileOpened(account)
    setActiveService(serviceOf(account))
    setActive(account)
    setView("flow")
  }

  const selectService = (service: ServiceId) => {
    if (workspaceClosing) return
    setActiveService(service)
    setQuery("")
    setMenu(null)
    const remembered = resumableAccount(accounts, workspaceMemory, service)
    if (remembered) openProfile(remembered)
    else {
      setActive(null)
      setView("accounts")
    }
  }

  const handleAddAccount = () => {
    rememberDialogTrigger()
    setRenamingAccount(null)
    if (usesFlowSessionDirectly(activeService)) {
      const linkedIds = new Set(
        accounts
          .filter((a) => serviceOf(a) === activeService && a.flowSessionId)
          .map((a) => a.flowSessionId as string)
      )
      const firstAvailable = accounts.find(
        (a) => serviceOf(a) === "flow" && !linkedIds.has(a.id)
      )
      setFlowSessionId(firstAvailable?.id || "")
      setNewAccountName(firstAvailable?.name || "")
    } else {
      setFlowSessionId("")
      setNewAccountName("")
    }
    setAccountNameEdited(false)
    setGoogleAccountEmail("")
    setFacebookMode("normal")
    setFacebookToken("")
    setAddAccountError("")
    setAddAccountOpen(true)
  }

  const closeAccountDialog = () => {
    if (accountSubmitting) return
    setFacebookToken("")
    setAddAccountOpen(false)
  }

  const createAccount = () => {
    if (accountSubmitting) return
    const name = newAccountName.trim()
    if (!name) {
      setAddAccountError("Please enter an account name.")
      return
    }
    if (name.length > 80) {
      setAddAccountError("Account name must be 80 characters or fewer.")
      return
    }
    const googleEmail = googleAccountEmail.trim().toLowerCase()
    if (
      (renamingAccount ? serviceOf(renamingAccount) : activeService) === "flow" &&
      googleEmail &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(googleEmail)
    ) {
      setAddAccountError("Enter a valid Google email, or leave it blank.")
      return
    }
    if (renamingAccount) {
      setAccounts((current) =>
        current.map((account) =>
          account.id === renamingAccount.id
            ? { ...account, name, ...(serviceOf(account) === "flow" ? { email: googleEmail || null } : {}) }
            : account
        )
      )
      setAddAccountOpen(false)
      setRenamingAccount(null)
      return
    }
    // A session picked for another service must not leak into one without Google sign-in.
    const source = flowSessionId && supportsGoogleSession(activeService)
      ? accounts.find((account) => account.id === flowSessionId && serviceOf(account) === "flow")
      : undefined
    if (usesFlowSessionDirectly(activeService) && !source) {
      setAddAccountError(`${SERVICES[activeService].shortName} profiles must use an existing Flow profile. Add a Flow profile first or choose an available one.`)
      return
    }
    if (flowSessionId && supportsGoogleSession(activeService) && !source) {
      setAddAccountError("The selected Flow profile is no longer available. Select another profile or normal login.")
      return
    }
    if (
      source &&
      accounts.some((account) => serviceOf(account) === activeService && account.flowSessionId === source.id)
    ) {
      setAddAccountError("This service already has a profile using that Flow session. Open the existing profile or select another session.")
      return
    }
    const a: Account = {
      id: crypto.randomUUID(),
      name,
      email: activeService === "flow" ? googleEmail || null : null,
      avatarUrl: SERVICES[activeService].logo,
      avatar: "NF",
      favorite: false,
      order:
        Math.max(-1, ...accounts.filter((account) => serviceOf(account) === activeService).map((account) => account.order)) + 1,
      addedAt: Date.now(),
      service: activeService,
      ...(source && activeService !== "flow" ? { flowSessionId: source.id } : {}),
    }
    if (activeService === "facebook" && facebookMode === "token") {
      const token = facebookToken.trim()
      if (!token) {
        setAddAccountError("Paste the access token.")
        return
      }
      const tokenAccount: Account = { ...a, facebookMode: "token" }
      delete tokenAccount.flowSessionId
      const before = accounts
      const next = [...accounts, tokenAccount]
      setAccountSubmitting(true)
      // The profile must exist on disk before its Page tokens can be saved.
      void saveAccounts(next)
        .then(() => invoke("facebook_pages_connect", { accountId: tokenAccount.id, token }))
        .then(() => {
          setAccounts(next)
          setFacebookToken("")
          setAddAccountOpen(false)
        })
        .catch(async (error) => {
          await saveAccounts(before).catch(() => undefined)
          setAddAccountError(String(error))
        })
        .finally(() => setAccountSubmitting(false))
      return
    }
    setAccounts((current) => [...current, a])
    setAddAccountOpen(false)
  }

  const updateProfileAvatar = (avatar: string) => {
    const next = { ...profile, avatar }
    setProfile(next)
    try {
      localStorage.setItem("flowpilot-profile", JSON.stringify(next))
    } catch {
      setCacheNotice("Avatar image is too large to save in local storage.")
    }
  }

  const updateProfileName = (name: string) => {
    const next = { ...profile, name: name.slice(0, 60) }
    setProfile(next)
    try {
      localStorage.setItem("flowpilot-profile", JSON.stringify(next))
    } catch {
      setCacheNotice("Could not save profile name in local storage.")
    }
  }

  const moveAccountByOffset = (id: string, delta: -1 | 1) => {
    setAccounts((current) => {
      const target = current.find((account) => account.id === id)
      if (!target) return current
      const serviceId = serviceOf(target)
      const ordered = current.filter((account) => serviceOf(account) === serviceId).sort((a, b) => a.order - b.order)
      const index = ordered.findIndex((account) => account.id === id)
      const nextIndex = index + delta
      if (index < 0 || nextIndex < 0 || nextIndex >= ordered.length) return current
      const [moved] = ordered.splice(index, 1)
      ordered.splice(nextIndex, 0, moved)
      const orderById = new Map(ordered.map((account, idx) => [account.id, idx]))
      return current.map((account) =>
        serviceOf(account) === serviceId ? { ...account, order: orderById.get(account.id) ?? account.order } : account
      )
    })
  }

  const hasHydratedAccounts = useRef(false)

  useEffect(() => {
    if (accountsLoaded) return
    void loadAccounts()
      .then((saved) => {
        setAccounts(saved as Account[])
        setAccountStorageReady(true)
      })
      .catch((error) => {
        console.error("Account storage is unavailable", error)
        setAccountStorageError("Account data could not be loaded. Changes are disabled to protect existing accounts.")
      })
      .finally(() => setAccountsLoaded(true))
  }, [accountsLoaded])

  useEffect(() => {
    if (!accountsLoaded || !accountStorageReady) return
    if (!hasHydratedAccounts.current) {
      hasHydratedAccounts.current = true
      return
    }
    void saveAccounts(accounts)
      .then(() => setAccountStorageError(""))
      .catch((error) => {
        console.error("Account changes could not be saved", error)
        setAccountStorageError(
          "Account changes could not be saved. Do not close Flowpilot until the storage issue is resolved."
        )
      })
  }, [accounts, accountsLoaded, accountStorageReady])

  useEffect(() => {
    const activeStillExists = active !== null && accounts.some((account) => account.id === active.id)
    if (view === "flow" && !activeStillExists) {
      setActive(null)
      setFullView(false)
      setView("accounts")
    } else if (view !== "flow" && fullView) {
      setFullView(false)
    }
  }, [active, accounts, view, fullView])

  const serviceAccounts = useMemo(
    () => accounts.filter((account) => serviceOf(account) === activeService).sort((a, b) => a.order - b.order),
    [accounts, activeService]
  )

  const workspaceAccounts = useMemo(() => sortProfileCards(serviceAccounts, profileSort), [serviceAccounts, profileSort])

  // Profile tab context menu: close open profiles around the clicked tab.
  const closeProfiles = (account: Account, mode: ProfileCloseMode) => {
    const svc = serviceOf(account)
    const ids = workspaceAccounts.map((candidate) => candidate.id)
    const targets = profileCloseTargets(ids, ids.indexOf(account.id), mode)
    if (targets.length === 0) return
    void invoke<string[]>("close_profiles", { service: svc, accountIds: targets })
      .then((skipped) => {
        const closed = targets.filter((id) => !skipped.includes(id))
        const recent = workspaceMemory[svc]
        if (recent && closed.includes(recent)) {
          setWorkspaceMemory((current) => forgetWorkspaces(current, "profile", svc, recent))
          if (active?.id === recent && serviceOf(active) === svc) {
            setActive(null)
            setFullView(false)
            setView("accounts")
          }
        }
        if (skipped.length > 0) {
          setCacheNotice(`${skipped.length} profile(s) stayed open because they are downloading or running automation.`)
        }
      })
      .catch((error) => console.error("Unable to close profiles", error))
  }

  const shareableSources = useMemo(
    () =>
      availableSharedSources(
        accounts.filter((account) => serviceOf(account) === "flow"),
        accounts.filter((account) => serviceOf(account) === activeService)
      ),
    [accounts, activeService]
  )

  const favoriteCount = accounts.filter((a) => a.favorite).length

  const visible = useMemo(
    () =>
      (view === "favorites" ? accounts : serviceAccounts).filter(
        (a) =>
          (view !== "favorites" || a.favorite) &&
          `${a.name} ${a.email || ""}`.toLowerCase().includes(query.toLowerCase())
      ),
    [accounts, serviceAccounts, query, view]
  )

  const { draggingId, dragTargetId, dragTargetAfter, dragOrderIds, clearDragOrder, beginPointerDrag } = useProfileDragReorder({
    view,
    query,
    profileSort,
    serviceAccounts,
    setAccounts,
  })

  const displayed = useMemo(() => {
    if (dragOrderIds && view === "accounts" && profileSort.key === "manual") {
      const byId = new Map(visible.map((account) => [account.id, account]))
      return dragOrderIds.map((id) => byId.get(id)).filter(Boolean) as Account[]
    }
    return view === "accounts" ? sortProfileCards(visible, profileSort) : visible
  }, [dragOrderIds, view, visible, profileSort])

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      setMenu(null)
      if (!deleteLock.current) setDialog(null)
      setAddAccountOpen(false)
      setBulkShareOpen(false)
    }
    window.addEventListener("keydown", dismiss)
    return () => window.removeEventListener("keydown", dismiss)
  }, [])

  // "View log" of a project filters the Log once; opened from the sidebar it shows everything
  useEffect(() => {
    if (view !== "logs") setLogSource("all")
  }, [view])

  useEffect(() => {
    if (!menu) return
    const dismiss = (event: MouseEvent) => {
      if (!(event.target as Element).closest(".menu-wrap")) setMenu(null)
    }
    document.addEventListener("click", dismiss)
    return () => document.removeEventListener("click", dismiss)
  }, [menu])

  useDialogFocus(Boolean(dialog || addAccountOpen || bulkShareOpen || flowImportOpen), dialogReturnFocus)

  if (view === "motion") {
    return (
      <div className="app">
        <Sidebar view={view} setView={setView} accounts={accounts} activeService={activeService} onService={selectService} profile={profile} />
        <main className="content motion-page">
          <MotionControl
            profiles={sortProfileCards(
              accounts.filter((account) => serviceOf(account) === "flow"),
              sortByService.flow
            )}
          />
        </main>
      </div>
    )
  }

  if (view === "bulk") {
    return (
      <div className="app">
        <Sidebar view={view} setView={setView} accounts={accounts} activeService={activeService} onService={selectService} profile={profile} />
        <main className="content motion-page">
          <BulkVideo
            profiles={sortProfileCards(
              accounts.filter((account) => serviceOf(account) === "flow"),
              sortByService.flow
            )}
          />
        </main>
      </div>
    )
  }

  if (view === "affiliate") {
    return (
      <div className="app">
        <Sidebar view={view} setView={setView} accounts={accounts} activeService={activeService} onService={selectService} profile={profile} />
        <main className="content motion-page">
          <AffiliatePage accounts={accounts} onOpenLog={() => { setLogSource("affiliate"); setView("logs") }} />
        </main>
      </div>
    )
  }

  if (view === "prompts") {
    return (
      <div className="app">
        <Sidebar view={view} setView={setView} accounts={accounts} activeService={activeService} onService={selectService} profile={profile} />
        <main className="content prompts-page">
          <PromptLibrary />
        </main>
      </div>
    )
  }

  if (view === "logs") {
    return (
      <div className="app">
        <Sidebar view={view} setView={setView} accounts={accounts} activeService={activeService} onService={selectService} profile={profile} />
        <main className="content motion-page">
          <ConsoleLog initial={logSource} />
        </main>
      </div>
    )
  }

  if (view === "flow" && active) {
    return (
      <div className={`app ${fullView ? "full" : ""}`}>
        {!fullView && (
          <Sidebar
            view="flow"
            setView={setView}
            accounts={accounts}
            activeService={activeService}
            onService={selectService}
            profile={profile}
            disabled={workspaceClosing}
          />
        )}
        <main className="content flow-content">
          {serviceOf(active) === "facebook" && active.facebookMode === "token" ? (
            <FacebookPageView
              account={active}
              accounts={workspaceAccounts}
              onSelectAccount={(account) => {
                if (account.id !== active.id) {
                  markProfileOpened(account)
                  setActive(account)
                }
              }}
              onCloseProfiles={closeProfiles}
              onOpened={(account) =>
                setWorkspaceMemory((current) => rememberWorkspace(current, serviceOf(account), account.id))
              }
              onBack={() => {
                setFullView(false)
                setView("accounts")
              }}
              onAddAccount={() => {
                setFullView(false)
                setView("accounts")
                handleAddAccount()
              }}
            />
          ) : (
          <FlowShell
            key={serviceOf(active)}
            downloadNotice={downloadNotice}
            onDismissDownload={() => setDownloadNotice("")}
            account={active}
            onCloseProfiles={closeProfiles}
            onOpened={(account) =>
              setWorkspaceMemory((current) => rememberWorkspace(current, serviceOf(account), account.id))
            }
            onClosingChange={setWorkspaceClosing}
            onClosed={(scope) => {
              setWorkspaceMemory((current) => forgetWorkspaces(current, scope, serviceOf(active), active.id))
              setActive(null)
              setFullView(false)
              setView("accounts")
            }}
            accounts={workspaceAccounts}
            bookmarks={bookmarksByService[serviceOf(active) as BookmarkServiceId] || []}
            fullView={fullView}
            onToggleFullView={() => setFullView((current) => !current)}
            onSelectAccount={(account) => {
              if (account.id !== active.id) {
                markProfileOpened(account)
                setActive(account)
              }
            }}
            onSaveBookmark={(id, name, url) => saveBookmark(serviceOf(active) as BookmarkServiceId, id, name, url)}
            onDeleteBookmark={(id) => deleteBookmark(serviceOf(active) as BookmarkServiceId, id)}
            onBack={() => {
              setFullView(false)
              setView("accounts")
            }}
            onAddAccount={() => {
              setFullView(false)
              setView("accounts")
              handleAddAccount()
            }}
          />
          )}
        </main>
      </div>
    )
  }

  return (
    <div className="app">
      <Sidebar view={view} setView={setView} accounts={accounts} activeService={activeService} onService={selectService} profile={profile} />
      <main className={`content ${view === "accounts" || view === "favorites" ? "accounts-page" : "settings-page"}`}>
        <UpdateNotice
          onReview={() => {
            setSettingsTab("updates")
            setView("settings")
          }}
        />
        <DownloadNotice message={downloadNotice} onDismiss={() => setDownloadNotice("")} />
        <header>
          {view === "accounts" && <img className="head-logo" src={SERVICES[activeService].logo} width="32" height="32" alt="" />}
          <h1>{view === "settings" ? "Settings" : view === "favorites" ? "Favorites" : SERVICES[activeService].name}</h1>
          {view !== "settings" && <span className="count-pill">{plural(view === "favorites" ? favoriteCount : serviceAccounts.length, "profile")}</span>}
          {view === "accounts" && (
            <div className="header-actions">
              <MoreMenu
                items={[
                  ...(activeService === "flow"
                    ? [
                        {
                          label: flowScanRunning ? "Checking Flow profiles…" : "Check & Re-login All",
                          note: "Checks every Flow session",
                          disabled: !accountStorageReady || flowScanRunning || serviceAccounts.length === 0,
                          run: () => void checkAllFlowProfiles(),
                        },
                        {
                          label: "Bulk Add Account",
                          note: "Several new profiles at once",
                          disabled: !accountStorageReady || flowScanRunning,
                          run: () => {
                            rememberDialogTrigger()
                            setMenu(null)
                            setFlowImportOpen(true)
                          },
                        },
                      ]
                    : []),
                  ...(supportsGoogleSession(activeService)
                    ? [
                        {
                          label: "Bulk Add Profile",
                          note: "From existing Flow profiles",
                          disabled: !accountStorageReady || bulkShareRunning || shareableSources.length === 0,
                          run: openBulkShare,
                        },
                      ]
                    : []),
                ]}
              />
              <button className="primary" disabled={!accountStorageReady || flowScanRunning || bulkShareRunning} onClick={handleAddAccount}>
                <Icon name="add" /> Add account
              </button>
            </div>
          )}
        </header>

        {view === "accounts" && (
          <ProfileSwitcher
            accounts={workspaceAccounts}
            activeId={workspaceMemory[activeService]}
            onSelect={openProfile}
            onClose={closeProfiles}
          />
        )}

        <section className={view === "settings" ? "settings-sheet" : "accounts-sheet"}>
          {view === "settings" ? (
            <>
              {accountStorageError && <div className="cache-status" role="alert">{accountStorageError}</div>}
              {cacheNotice && (
                <div className="cache-status" role="status">
                  <span>{cacheNotice}</span>
                  <button type="button" className="icon-dismiss" aria-label="Dismiss cache status" onClick={() => setCacheNotice("")}>
                    ×
                  </button>
                </div>
              )}
              <SettingsView
                settingsTab={settingsTab}
                setSettingsTab={setSettingsTab}
                profile={profile}
                onAvatarChange={updateProfileAvatar}
                onNameChange={updateProfileName}
                accountCount={accounts.length}
                clearingAllCaches={clearingAllCaches}
                onClearAllCaches={() => void handleClearAllAccountCaches()}
                onCheckFlowProfiles={() => void checkAllFlowProfiles()}
              />
            </>
          ) : (
            <AccountsView
              view={view === "favorites" ? "favorites" : "accounts"}
              activeService={activeService}
              accounts={accounts}
              serviceAccounts={serviceAccounts}
              displayed={displayed}
              accountsLoaded={accountsLoaded}
              accountStorageReady={accountStorageReady}
              accountStorageError={accountStorageError}
              query={query}
              setQuery={setQuery}
              profileSort={profileSort}
              onChangeSort={changeProfileSort}
              onReverseSort={reverseProfileSort}
              cacheNotice={cacheNotice}
              onDismissCacheNotice={() => setCacheNotice("")}
              bulkShareService={bulkShareService}
              bulkShareRunning={bulkShareRunning}
              bulkShareProgress={bulkShareProgress}
              bulkShareResults={bulkShareResults}
              onStopBulkShare={() => { bulkShareStop.current = true }}
              flowScanResults={flowScanResults}
              workspaceMemory={workspaceMemory}
              menu={menu}
              onToggleMenu={(id) => setMenu(menu === id ? null : id)}
              onOpenProfile={openProfile}
              onCloseProfile={(a) => {
                const svc = serviceOf(a)
                void invoke("close_workspaces", { service: svc, accountId: a.id })
                  .then(() => {
                    setWorkspaceMemory((current) => forgetWorkspaces(current, "profile", svc, a.id))
                    if (active?.id === a.id && serviceOf(active) === svc) {
                      setActive(null)
                    }
                  })
                  .catch((err) => console.error("Unable to close profile workspace", err))
              }}
              onToggleFavorite={handleToggleFavorite}
              onDelete={handleDelete}
              onRename={handleRename}
              onClearCache={(a) => void handleClearAccountCache(a)}
              clearingCacheId={clearingCacheId}
              clearingAllCaches={clearingAllCaches}
              draggingId={draggingId}
              dragTargetId={dragTargetId}
              dragTargetAfter={dragTargetAfter}
              onMoveOffset={moveAccountByOffset}
              onPointerDown={beginPointerDrag}
            />
          )}
        </section>

        <DeleteAccountDialog
          dialog={dialog}
          accounts={accounts}
          deleting={deleting}
          deleteError={deleteError}
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmDelete()}
        />

        <BulkShareDialog
          isOpen={bulkShareOpen}
          activeService={activeService}
          shareableSources={shareableSources}
          bulkShareSelected={bulkShareSelected}
          setBulkShareSelected={setBulkShareSelected}
          bulkShareRunning={bulkShareRunning}
          addAccountError={addAccountError}
          onClose={() => setBulkShareOpen(false)}
          onSubmit={() => void createBulkSharedProfiles()}
        />

        <FlowImportLoginDialog
          isOpen={flowImportOpen}
          accounts={accounts}
          onClose={() => setFlowImportOpen(false)}
          onSaveNewAccounts={async (additions) => {
            try {
              const latest = (await loadAccounts()) ?? accounts
              const existingIds = new Set(latest.map((a) => a.id))
              const nextAccounts = [
                ...latest,
                ...additions.filter((a) => !existingIds.has(a.id)),
              ]
              await saveAccounts(nextAccounts)
              setAccounts(nextAccounts)
              return true
            } catch {
              return false
            }
          }}
        />

        <AccountFormDialog
          isOpen={addAccountOpen}
          renamingAccount={renamingAccount}
          activeService={activeService}
          accounts={accounts}
          flowSessionId={flowSessionId}
          setFlowSessionId={setFlowSessionId}
          newAccountName={newAccountName}
          setNewAccountName={setNewAccountName}
          setAccountNameEdited={setAccountNameEdited}
          accountNameEdited={accountNameEdited}
          googleAccountEmail={googleAccountEmail}
          setGoogleAccountEmail={setGoogleAccountEmail}
          addAccountError={addAccountError}
          setAddAccountError={setAddAccountError}
          facebookMode={facebookMode}
          setFacebookMode={setFacebookMode}
          facebookToken={facebookToken}
          setFacebookToken={setFacebookToken}
          submitting={accountSubmitting}
          onClose={closeAccountDialog}
          onSubmit={createAccount}
        />
      </main>
    </div>
  )
}

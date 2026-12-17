import type { PointerEvent as ReactPointerEvent } from "react"
import { SERVICES, requiresManualSharedSignIn, type ServiceId } from "../services/service-registry"
import {
  PROFILE_SORT_OPTIONS,
  type ProfileSort,
  type ProfileSortKey,
} from "../services/profile-features"
import { serviceOf, type Account, type AppView } from "../types"
import { type WorkspaceMemory } from "../services/workspace-policy"
import ProfileCard from "./ProfileCard"

type AccountsViewProps = {
  view: Extract<AppView, "accounts" | "favorites">
  activeService: ServiceId
  accounts: Account[]
  serviceAccounts: Account[]
  displayed: Account[]
  favoriteCount: number
  accountsLoaded: boolean
  accountStorageReady: boolean
  accountStorageError: string
  query: string
  setQuery: (q: string) => void
  profileSort: ProfileSort
  onChangeSort: (key: ProfileSortKey) => void
  onReverseSort: () => void
  cacheNotice: string
  onDismissCacheNotice: () => void
  bulkShareService: ServiceId | null
  bulkShareRunning: boolean
  bulkShareProgress: string
  bulkShareResults: Record<string, string>
  onStopBulkShare: () => void
  flowScanResults: Record<string, string>
  workspaceMemory: WorkspaceMemory
  menu: string | null
  onToggleMenu: (id: string) => void
  onOpenProfile: (a: Account) => void
  onCloseProfile: (a: Account) => void
  onToggleFavorite: (a: Account) => void
  onDelete: (a: Account) => void
  onRename: (a: Account) => void
  onClearCache: (a: Account) => void
  clearingCacheId: string | null
  clearingAllCaches: boolean
  draggingId: string | null
  dragTargetId: string | null
  dragTargetAfter: boolean
  onMoveOffset: (id: string, delta: -1 | 1) => void
  onPointerDown: (id: string, event: ReactPointerEvent<HTMLElement>) => void
}

export default function AccountsView({
  view,
  activeService,
  accounts,
  serviceAccounts,
  displayed,
  favoriteCount,
  accountsLoaded,
  accountStorageReady,
  accountStorageError,
  query,
  setQuery,
  profileSort,
  onChangeSort,
  onReverseSort,
  cacheNotice,
  onDismissCacheNotice,
  bulkShareService,
  bulkShareRunning,
  bulkShareProgress,
  bulkShareResults,
  onStopBulkShare,
  flowScanResults,
  workspaceMemory,
  menu,
  onToggleMenu,
  onOpenProfile,
  onCloseProfile,
  onToggleFavorite,
  onDelete,
  onRename,
  onClearCache,
  clearingCacheId,
  clearingAllCaches,
  draggingId,
  dragTargetId,
  dragTargetAfter,
  onMoveOffset,
  onPointerDown,
}: AccountsViewProps) {
  return (
    <>
      <div className="profiles-heading">
        <div className="profiles-title">
          <h2>Profiles</h2>
          <span>{view === "favorites" ? favoriteCount : serviceAccounts.length}</span>
        </div>
        <div className="profile-list-controls">
          <div className="search">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <input
              aria-label="Search accounts"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search accounts..."
            />
          </div>
          {view === "accounts" && (
            <div className="profile-sort-controls">
              <label className="profile-sort-wrap">
                <span className="sr-only">Sort profiles</span>
                <select
                  aria-label="Sort profiles"
                  className="profile-sort"
                  value={profileSort.key}
                  onChange={(event) => onChangeSort(event.target.value as ProfileSortKey)}
                >
                  {PROFILE_SORT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              {profileSort.key !== "manual" && (
                <button
                  type="button"
                  className="secondary profile-sort-direction"
                  onClick={onReverseSort}
                  aria-label={
                    profileSort.direction === "asc"
                      ? "Sort ascending. Switch to descending"
                      : "Sort descending. Switch to ascending"
                  }
                  title={profileSort.direction === "asc" ? "Ascending · click for descending" : "Descending · click for ascending"}
                >
                  {profileSort.direction === "asc" ? "↑" : "↓"}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {accountStorageError && <div className="cache-status" role="alert">{accountStorageError}</div>}
      {cacheNotice && (
        <div className="cache-status" role="status">
          <span>{cacheNotice}</span>
          <button type="button" className="icon-dismiss" aria-label="Dismiss cache status" onClick={onDismissCacheNotice}>
            ×
          </button>
        </div>
      )}

      {view === "accounts" &&
        activeService === bulkShareService &&
        (bulkShareRunning || Object.keys(bulkShareResults).length > 0) && (
          <section
            className="cache-status bulk-login-report"
            role="status"
            aria-label="Bulk shared Google sign-in results"
          >
            <div>
              <strong>
                {bulkShareService !== null && requiresManualSharedSignIn(bulkShareService)
                  ? "Bulk Add Profile"
                  : "Bulk Google sign-in"}{" "}
                {bulkShareRunning ? `· ${bulkShareProgress}` : "· completed"}
              </strong>
              <ul>
                {accounts
                  .filter((a) => serviceOf(a) === activeService && bulkShareResults[a.id])
                  .map((a) => (
                    <li key={a.id}>
                      {a.name}: {bulkShareResults[a.id]}
                    </li>
                  ))}
              </ul>
            </div>
            {bulkShareRunning && (
              <button type="button" className="secondary" onClick={onStopBulkShare}>
                Stop after current profile
              </button>
            )}
          </section>
        )}

      {view === "accounts" && activeService === "flow" && Object.keys(flowScanResults).length > 0 && (
        <section className="cache-status" role="status" aria-label="Google Flow profile check results">
          <strong>Google Flow session check</strong>
          <ul>
            {serviceAccounts
              .filter((a) => flowScanResults[a.id])
              .map((a) => (
                <li key={a.id}>
                  {a.name}: {flowScanResults[a.id]}
                </li>
              ))}
          </ul>
        </section>
      )}

      {!accountsLoaded && <p className="account-empty" role="status">Loading saved profiles…</p>}
      {accountsLoaded && accountStorageReady && displayed.length === 0 && (
        <div className="account-empty" role="status">
          <h2>
            {query
              ? "No matching accounts"
              : view === "favorites"
              ? "No favorites yet"
              : `No ${SERVICES[activeService].shortName} accounts yet`}
          </h2>
          <p>
            {query
              ? "Try a different profile name."
              : view === "favorites"
              ? "Mark an account as a favorite to find it here."
              : "Add an account to create your first profile for this service."}
          </p>
        </div>
      )}
      <div className="profiles-scroll-region">
        <div className="grid">
          {displayed.map((a, index) => (
            <ProfileCard
              key={a.id}
              a={a}
              resumable={workspaceMemory[serviceOf(a)] === a.id}
              sessionSource={accounts.find((source) => source.id === a.flowSessionId)?.name}
              menuOpen={menu === a.id}
              onMenu={() => onToggleMenu(a.id)}
              onOpen={() => onOpenProfile(a)}
              onClose={() => onCloseProfile(a)}
              onFavorite={() => onToggleFavorite(a)}
              onDelete={() => onDelete(a)}
              onRename={() => onRename(a)}
              onClearCache={() => onClearCache(a)}
              cacheBusy={clearingCacheId === a.id || clearingAllCaches}
              dragEnabled={view === "accounts" && profileSort.key === "manual" && !query.trim()}
              canMoveUp={index > 0}
              canMoveDown={index < displayed.length - 1}
              onMoveOffset={(delta) => onMoveOffset(a.id, delta)}
              isDragging={draggingId === a.id}
              dropPosition={
                dragTargetId === a.id ? (dragTargetAfter ? "after" : "before") : null
              }
              onPointerDown={(event) => onPointerDown(a.id, event)}
            />
          ))}
        </div>
      </div>
    </>
  )
}

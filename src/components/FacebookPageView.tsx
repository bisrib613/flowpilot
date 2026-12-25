import { invoke } from "@tauri-apps/api/core"
import { useEffect, useState } from "react"
import type { ProfileCloseMode } from "../services/workspace-policy"
import type { Account } from "../types"
import ExcludePages from "./ExcludePages"
import ProfileSwitcher from "./ProfileSwitcher"

type PageInfo = { id: string; name: string; expiresAt: number | null }
type Post = {
  id: string
  message: string | null
  created_time: string | null
  scheduled_publish_time: number | null
  picture: string | null
  url: string
  reactions: number | null
  comments: number | null
  shares: number | null
}
type PostList = { posts: Post[]; next: string | null }
type Tab = "recent" | "scheduled" | "add"

function errorText(error: unknown): string {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "Something went wrong."
}

function expiryLabel(expiresAt: number | null): { text: string; warn: boolean } {
  if (expiresAt === 0) return { text: "Token does not expire", warn: false }
  if (expiresAt === null) return { text: "Token expiry unknown", warn: false }
  const days = (expiresAt * 1000 - Date.now()) / 86_400_000
  const date = new Date(expiresAt * 1000).toLocaleString()
  if (days <= 0) return { text: `Token expired ${date}`, warn: true }
  return { text: `Token expires ${date}`, warn: days < 7 }
}

/** datetime-local value (local time) to Unix seconds. */
function toUnix(local: string): number | null {
  if (!local) return null
  const ms = new Date(local).getTime()
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

/** Unix seconds to a datetime-local value. */
function toLocalInput(unix: number): string {
  const d = new Date(unix * 1000)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

export default function FacebookPageView({
  account,
  accounts,
  onSelectAccount,
  onCloseProfiles,
  onOpened,
  onBack,
  onAddAccount,
}: {
  account: Account
  accounts: Account[]
  onSelectAccount: (account: Account) => void
  onCloseProfiles: (account: Account, mode: ProfileCloseMode) => void
  onOpened: (account: Account) => void
  onBack: () => void
  onAddAccount: () => void
}) {
  const [pages, setPages] = useState<PageInfo[]>([])
  const [pagesLoaded, setPagesLoaded] = useState(false)
  const [pageId, setPageId] = useState("")
  const [tab, setTab] = useState<Tab>("recent")
  const [list, setList] = useState<PostList>({ posts: [], next: null })
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [reload, setReload] = useState(0)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [rescheduling, setRescheduling] = useState<{ id: string; at: string } | null>(null)
  const [tokenOpen, setTokenOpen] = useState(false)
  const [token, setToken] = useState("")
  const [message, setMessage] = useState("")
  const [link, setLink] = useState("")
  const [photos, setPhotos] = useState<string[]>([])
  const [video, setVideo] = useState<string | null>(null)
  const [scheduleAt, setScheduleAt] = useState("")
  const [publishing, setPublishing] = useState(false)

  const page = pages.find((candidate) => candidate.id === pageId) || null

  useEffect(() => {
    onOpened(account)
    let active = true
    setPagesLoaded(false)
    setPages([])
    setPageId("")
    setError("")
    setNotice("")
    setTokenOpen(false)
    void invoke<Record<string, PageInfo[]>>("facebook_pages_list")
      .then((index) => {
        if (!active) return
        const found = index[account.id] ?? []
        setPages(found)
        if (found.length === 1) setPageId(found[0].id)
      })
      .catch((reason) => active && setError(errorText(reason)))
      .finally(() => active && setPagesLoaded(true))
    return () => {
      active = false
    }
    // onOpened is recreated on every parent render; the profile id is the trigger.
  }, [account.id])

  useEffect(() => {
    if (!pageId || tab === "add") return
    let active = true
    setLoading(true)
    setError("")
    setEditing(null)
    setRescheduling(null)
    void invoke<PostList>("facebook_page_posts", { accountId: account.id, pageId, scheduled: tab === "scheduled", after: null })
      .then((result) => active && setList(result))
      .catch((reason) => {
        if (!active) return
        setList({ posts: [], next: null })
        setError(errorText(reason))
      })
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [account.id, pageId, tab, reload])

  const loadMore = async () => {
    if (!list.next) return
    setLoading(true)
    try {
      const more = await invoke<PostList>("facebook_page_posts", {
        accountId: account.id,
        pageId,
        scheduled: tab === "scheduled",
        after: list.next,
      })
      setList((current) => ({ posts: [...current.posts, ...more.posts], next: more.next }))
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setLoading(false)
    }
  }

  const runOnPost = async (postId: string, action: () => Promise<unknown>, done: string) => {
    setBusyId(postId)
    setError("")
    setNotice("")
    try {
      await action()
      setNotice(done)
      setEditing(null)
      setRescheduling(null)
      setReload((n) => n + 1)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusyId("")
    }
  }

  const update = (postId: string, changes: { message?: string; publishNow?: boolean; scheduleAt?: number | null }, done: string) =>
    runOnPost(
      postId,
      () =>
        invoke("facebook_post_update", {
          accountId: account.id,
          pageId,
          postId,
          message: changes.message ?? null,
          publishNow: changes.publishNow ?? false,
          scheduleAt: changes.scheduleAt ?? null,
        }),
      done
    )

  const remove = (post: Post) => {
    const preview = (post.message || "this post").slice(0, 80)
    if (!window.confirm(`Delete "${preview}" from ${page?.name ?? "the Page"}? This cannot be undone.`)) return
    void runOnPost(post.id, () => invoke("facebook_post_delete", { accountId: account.id, pageId, postId: post.id }), "Post deleted.")
  }

  const openPost = (url: string) => {
    void invoke("facebook_open_url", { url }).catch((reason) => setError(errorText(reason)))
  }

  const chooseMedia = async (kind: "photo" | "video") => {
    setError("")
    try {
      const files = await invoke<string[]>("facebook_choose_media", { kind })
      if (files.length === 0) return
      if (kind === "photo") {
        setVideo(null)
        setLink("")
        setPhotos((current) => [...current, ...files.filter((file) => !current.includes(file))].slice(0, 10))
      } else {
        setPhotos([])
        setLink("")
        setVideo(files[0])
      }
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  const publish = async () => {
    const schedule = toUnix(scheduleAt)
    if (scheduleAt && schedule === null) {
      setError("Choose a valid schedule time.")
      return
    }
    setPublishing(true)
    setError("")
    setNotice("")
    try {
      await invoke("facebook_publish", {
        accountId: account.id,
        pageId,
        message,
        link: link.trim() || null,
        photos,
        video,
        scheduleAt: schedule,
      })
      setMessage("")
      setLink("")
      setPhotos([])
      setVideo(null)
      setScheduleAt("")
      setNotice(schedule ? "Post scheduled." : "Post published.")
      setTab(schedule ? "scheduled" : "recent")
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setPublishing(false)
    }
  }

  const replaceToken = async () => {
    setError("")
    setNotice("")
    setBusyId("token")
    try {
      const connected = await invoke<PageInfo[]>("facebook_pages_connect", { accountId: account.id, token })
      setPages(connected)
      setToken("")
      setTokenOpen(false)
      if (!connected.some((candidate) => candidate.id === pageId)) setPageId(connected.length === 1 ? connected[0].id : "")
      setNotice(`Token saved for ${connected.length} Page${connected.length === 1 ? "" : "s"}.`)
      setReload((n) => n + 1)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusyId("")
    }
  }

  const minSchedule = toLocalInput(Math.floor(Date.now() / 1000) + 11 * 60)

  return (
    <div className="flow-shell">
      <header className="flow-bar">
        <button type="button" className="back" onClick={onBack}>
          ‹ Accounts
        </button>
        <h1 className="sr-only">Facebook Pages</h1>
        <span className="flow-status is-ready" role="status">
          Facebook · Token
        </span>
        <div className="flow-controls">
          <button type="button" className="back" onClick={onAddAccount}>
            Add account
          </button>
          <button type="button" className="back" onClick={() => setTokenOpen((open) => !open)}>
            Replace token
          </button>
        </div>
      </header>
      <ProfileSwitcher accounts={accounts} activeId={account.id} onSelect={onSelectAccount} onClose={onCloseProfiles} />
      <div className="fb-page-view">
        <aside className="fb-page-list" aria-label="Pages">
          <h2>Pages</h2>
          {!pagesLoaded ? (
            <p className="session-note">Loading…</p>
          ) : pages.length === 0 ? (
            <p className="session-note">No Page saved for this profile. Use Replace token.</p>
          ) : (
            pages.map((candidate) => (
              <button
                type="button"
                key={candidate.id}
                className={candidate.id === pageId ? "active" : ""}
                aria-current={candidate.id === pageId ? "true" : undefined}
                onClick={() => {
                  setPageId(candidate.id)
                  setNotice("")
                  if (tab === "add") setTab("recent")
                }}
              >
                {candidate.name}
              </button>
            ))
          )}
          <ExcludePages refresh={pages} />
        </aside>
        <section className="fb-page-main">
          {tokenOpen && (
            <div className="fb-token-box">
              <label className="field-label" htmlFor="fb-replace-token">
                New access token
              </label>
              <input
                id="fb-replace-token"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Paste a Page or user access token"
              />
              <div className="fb-actions">
                <button type="button" className="primary" disabled={!token.trim() || busyId === "token"} onClick={() => void replaceToken()}>
                  {busyId === "token" ? "Connecting…" : "Save token"}
                </button>
                <button type="button" className="secondary" onClick={() => { setTokenOpen(false); setToken("") }}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          {!page ? (
            <p className="session-note">{pages.length > 1 ? "Choose a Page to see its posts." : ""}</p>
          ) : (
            <>
              <div className="fb-page-head">
                <h2>{page.name}</h2>
                <span className={expiryLabel(page.expiresAt).warn ? "dialog-error" : "session-note"}>{expiryLabel(page.expiresAt).text}</span>
                <button type="button" className="secondary" onClick={() => openPost(`https://www.facebook.com/${page.id}`)}>
                  Open Page in browser
                </button>
              </div>
              <div className="fb-tabs" role="tablist">
                {(["recent", "scheduled", "add"] as const).map((name) => (
                  <button
                    type="button"
                    role="tab"
                    key={name}
                    aria-selected={tab === name}
                    className={tab === name ? "active" : ""}
                    onClick={() => {
                      setTab(name)
                      setNotice("")
                    }}
                  >
                    {name === "recent" ? "Recent posts" : name === "scheduled" ? "Scheduled" : "Add post"}
                  </button>
                ))}
              </div>
              {error && <p className="dialog-error" role="alert">{error}</p>}
              {notice && <p className="settings-feedback" role="status">{notice}</p>}
              {tab === "add" ? (
                <div className="fb-compose">
                  <label className="field-label" htmlFor="fb-message">Text</label>
                  <textarea id="fb-message" rows={6} value={message} maxLength={60000} onChange={(event) => setMessage(event.target.value)} />
                  {photos.length === 0 && !video && (
                    <>
                      <label className="field-label" htmlFor="fb-link">Link (optional)</label>
                      <input id="fb-link" type="url" value={link} placeholder="https://…" onChange={(event) => setLink(event.target.value)} />
                    </>
                  )}
                  <div className="fb-actions">
                    <button type="button" className="secondary" disabled={!!video || photos.length >= 10} onClick={() => void chooseMedia("photo")}>
                      Add photos
                    </button>
                    <button type="button" className="secondary" disabled={photos.length > 0} onClick={() => void chooseMedia("video")}>
                      {video ? "Change video" : "Add video"}
                    </button>
                  </div>
                  {(photos.length > 0 || video) && (
                    <ul className="fb-media">
                      {photos.map((photo) => (
                        <li key={photo}>
                          {fileName(photo)}
                          <button type="button" className="secondary" onClick={() => setPhotos((current) => current.filter((p) => p !== photo))}>Remove</button>
                        </li>
                      ))}
                      {video && (
                        <li>
                          {fileName(video)}
                          <button type="button" className="secondary" onClick={() => setVideo(null)}>Remove</button>
                        </li>
                      )}
                    </ul>
                  )}
                  <label className="field-label" htmlFor="fb-schedule">Schedule (optional)</label>
                  <input id="fb-schedule" type="datetime-local" min={minSchedule} value={scheduleAt} onChange={(event) => setScheduleAt(event.target.value)} />
                  <p className="session-note">Leave empty to publish now. Scheduled posts must be at least 10 minutes ahead.</p>
                  <div className="fb-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={publishing || (!message.trim() && !link.trim() && photos.length === 0 && !video)}
                      onClick={() => void publish()}
                    >
                      {publishing ? "Posting…" : scheduleAt ? "Schedule post" : "Publish now"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="fb-posts">
                  {loading && list.posts.length === 0 && <p className="session-note">Loading posts…</p>}
                  {!loading && list.posts.length === 0 && !error && (
                    <p className="session-note">{tab === "scheduled" ? "No scheduled posts." : "No posts yet."}</p>
                  )}
                  {list.posts.map((post) => (
                    <article className="fb-post" key={post.id}>
                      {post.picture && <img src={post.picture} alt="" width={120} height={120} loading="lazy" referrerPolicy="no-referrer" />}
                      <div className="fb-post-body">
                        {editing?.id === post.id ? (
                          <textarea rows={4} value={editing.text} onChange={(event) => setEditing({ id: post.id, text: event.target.value })} />
                        ) : (
                          <p className="fb-post-text">{post.message || <em>(no text)</em>}</p>
                        )}
                        <p className="session-note">
                          {tab === "scheduled" && post.scheduled_publish_time
                            ? `Scheduled for ${new Date(post.scheduled_publish_time * 1000).toLocaleString()}`
                            : post.created_time
                              ? new Date(post.created_time).toLocaleString()
                              : ""}
                          {tab === "recent" && ` · ♥ ${post.reactions ?? 0} · 💬 ${post.comments ?? 0} · ↗ ${post.shares ?? 0}`}
                        </p>
                        {rescheduling?.id === post.id && (
                          <div className="fb-actions">
                            <input type="datetime-local" min={minSchedule} value={rescheduling.at} onChange={(event) => setRescheduling({ id: post.id, at: event.target.value })} />
                            <button
                              type="button"
                              className="primary"
                              disabled={busyId === post.id || !rescheduling.at}
                              onClick={() => void update(post.id, { scheduleAt: toUnix(rescheduling.at) }, "Schedule changed.")}
                            >
                              Save time
                            </button>
                            <button type="button" className="secondary" onClick={() => setRescheduling(null)}>Cancel</button>
                          </div>
                        )}
                        <div className="fb-actions">
                          {editing?.id === post.id ? (
                            <>
                              <button
                                type="button"
                                className="primary"
                                disabled={busyId === post.id}
                                onClick={() => void update(post.id, { message: editing.text }, "Post updated.")}
                              >
                                Save
                              </button>
                              <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
                            </>
                          ) : (
                            <button type="button" className="secondary" disabled={busyId === post.id} onClick={() => setEditing({ id: post.id, text: post.message || "" })}>
                              Edit
                            </button>
                          )}
                          {tab === "scheduled" && (
                            <>
                              <button
                                type="button"
                                className="secondary"
                                disabled={busyId === post.id}
                                onClick={() => {
                                  if (window.confirm("Publish this post now?")) void update(post.id, { publishNow: true }, "Post published.")
                                }}
                              >
                                Publish now
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                disabled={busyId === post.id}
                                onClick={() => setRescheduling({ id: post.id, at: post.scheduled_publish_time ? toLocalInput(post.scheduled_publish_time) : "" })}
                              >
                                Reschedule
                              </button>
                            </>
                          )}
                          <button type="button" className="secondary" onClick={() => openPost(post.url)}>
                            Open in browser
                          </button>
                          <button type="button" className="secondary danger-item" disabled={busyId === post.id} onClick={() => remove(post)}>
                            Delete
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                  {list.next && (
                    <button type="button" className="secondary" disabled={loading} onClick={() => void loadMore()}>
                      {loading ? "Loading…" : "Load more"}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {!page && error && <p className="dialog-error" role="alert">{error}</p>}
          {!page && notice && <p className="settings-feedback" role="status">{notice}</p>}
        </section>
      </div>
    </div>
  )
}
